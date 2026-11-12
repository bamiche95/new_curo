import { NextResponse } from 'next/server';

import { queryOne, queryRows } from '@/lib/db';
import { createCustomerRecord } from '@/lib/data/customers';
import { isAuthorizedCrmBridgeRequest } from '@/lib/transport/bridge-auth';
import { isExactCustomerMatch, normalizeCompanyName } from '@/lib/transport/match';
import { markCustomerTransportLinked } from '@/lib/transport/sync';

type Body = {
  transportCustomerId?: number;
  companyId?: number;
  customer?: {
    customerName?: string;
    contactName?: string | null;
    email?: string | null;
    phone?: string | null;
    address?: string | null;
    city?: string | null;
    town?: string | null;
    postcode?: string | null;
    country?: string | null;
    openingTimes?: string | null;
    sicCode?: string | null;
    companyNotes?: string | null;
    assignedTo?: number | null;
  };
};

type ExistingRow = {
  id: string;
  name: string;
  postcode: string | null;
  transport_customer_id: number | null;
};

/**
 * Creates (or adopts) the CRM counterpart of a transport customer.
 *
 * Idempotent on `transportCustomerId`; exact name + postcode matching adopts an
 * existing CRM account instead of duplicating it. Name-only matches are rejected with
 * 409 so the transport side leaves the pair in `needs_review` for a human.
 */
export async function POST(request: Request) {
  if (!isAuthorizedCrmBridgeRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const transportCustomerId = Number(body.transportCustomerId);
  const companyId = Number(body.companyId ?? 1);
  const incoming = body.customer;

  if (!Number.isInteger(transportCustomerId) || transportCustomerId <= 0) {
    return NextResponse.json({ error: 'transportCustomerId is required.' }, { status: 400 });
  }
  if (companyId !== 1) {
    return NextResponse.json({ error: 'Only company_id=1 is bridged.' }, { status: 400 });
  }
  const name = String(incoming?.customerName ?? '').trim();
  if (!name) {
    return NextResponse.json({ error: 'customerName is required.' }, { status: 400 });
  }

  const alreadyLinked = await queryOne<{ id: string }>(
    `SELECT id FROM customers WHERE transport_customer_id = ? LIMIT 1`,
    [transportCustomerId]
  );
  if (alreadyLinked) {
    return NextResponse.json({
      customerId: alreadyLinked.id,
      created: false,
      message: 'This transport customer was already linked.',
    });
  }

  const actor = await queryOne<{ id: string; name: string }>(
    `SELECT id, name FROM users ORDER BY is_admin DESC, name ASC LIMIT 1`
  );
  if (!actor) {
    return NextResponse.json(
      { error: 'The CRM has no user to record the import against.' },
      { status: 500 }
    );
  }

  try {
    const existingCustomers = await queryRows<ExistingRow>(
      `SELECT cu.id, cu.name, cu.transport_customer_id,
              (SELECT a.postcode FROM customer_addresses a
                WHERE a.customer_id = cu.id
                ORDER BY a.is_default DESC, a.id ASC LIMIT 1) AS postcode
         FROM customers cu
        WHERE cu.deleted_at IS NULL`
    );

    const exactMatches = existingCustomers.filter((candidate) =>
      isExactCustomerMatch(
        { name, postcode: incoming?.postcode ?? null },
        { name: candidate.name, postcode: candidate.postcode }
      )
    );

    if (exactMatches.length > 1) {
      return NextResponse.json(
        {
          error: `Found ${exactMatches.length} CRM customers with the same name and postcode; a human has to choose one.`,
        },
        { status: 409 }
      );
    }

    if (exactMatches.length === 1) {
      const customerId = exactMatches[0].id;
      const existingTransportId = exactMatches[0].transport_customer_id;
      if (
        existingTransportId !== null &&
        Number(existingTransportId) !== transportCustomerId
      ) {
        return NextResponse.json(
          {
            error: `That CRM customer is already linked to transport customer #${existingTransportId}.`,
          },
          { status: 409 }
        );
      }
      await markCustomerTransportLinked({
        customerId,
        transportCustomerId,
        actorId: actor.id,
        description: `Adopted transport customer #${transportCustomerId} from the transport bridge.`,
      });
      return NextResponse.json({
        customerId,
        created: false,
        message: 'Matched an existing CRM customer by name and postcode.',
      });
    }

    if (exactMatches.length === 0) {
      const wantedName = normalizeCompanyName(name);
      const nameMatches = existingCustomers.filter(
        (candidate) => normalizeCompanyName(candidate.name) === wantedName
      );
      if (nameMatches.length > 0) {
        return NextResponse.json(
          {
            error:
              'A CRM customer with this name already exists, but the postcode could not confirm it. Resolve the pair manually.',
          },
          { status: 409 }
        );
      }
    }

    const status = await queryOne<{ id: string }>(
      `SELECT id FROM customer_id_statuses WHERE code = 'CUSTOMER' LIMIT 1`
    );

    const created = await createCustomerRecord(
      {
        name,
        email: incoming?.email ?? '',
        phone: incoming?.phone ?? '',
        statusId: status?.id ?? '',
        industryId: '',
        owner: '',
        address: incoming?.address ?? '',
        address_line2: '',
        town: incoming?.town ?? '',
        city: incoming?.city ?? '',
        county: '',
        postcode: incoming?.postcode ?? '',
        country: incoming?.country ?? '',
        // The transport bridge knows nothing about administrator-defined fields; the
        // record is created with none, exactly as if the form had left them all blank.
        customValues: {},
      },
      { id: actor.id, name: 'Transport bridge' }
    );

    if (!created.ok) {
      // A concurrent request may have won the unique transport-id race. Return it.
      const raced = await queryOne<{ id: string }>(
        `SELECT id FROM customers WHERE transport_customer_id = ? LIMIT 1`,
        [transportCustomerId]
      );
      if (raced) {
        return NextResponse.json({ customerId: raced.id, created: false });
      }
      return NextResponse.json({ error: created.error }, { status: 422 });
    }

    await markCustomerTransportLinked({
      customerId: created.id,
      transportCustomerId,
      actorId: actor.id,
      description: `Created from transport customer #${transportCustomerId} by the CRM bridge.`,
    });

    return NextResponse.json({ customerId: created.id, created: true }, { status: 201 });
  } catch (error) {
    console.error('[internal/customers/from-transport]', error);
    return NextResponse.json(
      { error: 'Could not create the CRM customer.' },
      { status: 500 }
    );
  }
}
