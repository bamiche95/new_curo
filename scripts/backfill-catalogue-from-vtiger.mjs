/**
 * Backfills the quote catalogue from the legacy Vtiger database into `curo_next_db`.
 *
 *   npm run db:backfill-catalogue               # products + services
 *   npm run db:backfill-catalogue -- --products # only one of the two
 *   npm run db:backfill-catalogue -- --services
 *   npm run db:backfill-catalogue -- --dry-run  # report only, write nothing
 *
 * What is migrated:
 *   - products  (vtiger_products + vtiger_productcf + vtiger_crmentity)
 *   - services  (vtiger_service + vtiger_servicecf + vtiger_crmentity)
 *
 * What is deliberately NOT migrated:
 *   - The 2,168 quotes and their 6,016 lines (vtiger_quotes,
 *     vtiger_inventoryproductrel). Every line's listprice is 0.00000000 and every
 *     product/service is priced at 0.00, so an import would invent an itemised
 *     total that never existed. The money a legacy quote was worth lives on its
 *     header (vtiger_quotes.total / pre_tax_total), and the new `quotes` and
 *     `quote_items` tables therefore start empty -- `quotes.vtiger_quote_id` stays
 *     NULL so a later import can still be made idempotent.
 *   - Rows Vtiger has deleted (`vtiger_crmentity.deleted = 1`): 10 products and
 *     services, which leaves 184 products and 78 services.
 *   - `vtiger_products.discontinued` is copied AS IS into `is_active`. In this
 *     instance 1 means active: it is the flag on the 4,688 product lines that were
 *     actually used.
 *
 * Safe to re-run: every row is matched on `vtiger_product_id` / `vtiger_service_id`,
 * so a re-run refreshes instead of duplicating. A row created in the app carries no
 * Vtiger id and is never touched.
 *
 * Products and services share ONE id space in Vtiger (23424-23440 holds 11 services
 * and 5 products), so nothing may key a quotation line off a bare id -- an eventual
 * line import has to resolve products first, then services.
 *
 * Finishes by putting the `quote_no` sequence at RM3000, and only after asserting
 * that no stored quote number already reaches into that range.
 */
import mysql from 'mysql2/promise';
import { v4 as uuidv4 } from 'uuid';

import { loadEnv, newDbConfig, vtigerDbConfig } from './lib/load-env.mjs';

const flags = new Set(process.argv.slice(2));
const dryRun = flags.has('--dry-run');
const explicit = flags.has('--products') || flags.has('--services');
const wants = {
  products: !explicit || flags.has('--products'),
  services: !explicit || flags.has('--services'),
};

/** The sequence the quotes table numbers itself from (see the migration). */
const QUOTE_NO_SEQUENCE = { name: 'quote_no', prefix: 'RM', start: 3000 };

/** `id` is generated, `source` is only written on insert -- everything else refreshes. */
const PRODUCT_FIELDS = [
  'product_no',
  'name',
  'part_number',
  'category',
  'manufacturer',
  'product_type',
  'container',
  'container_type',
  'transport',
  'charge',
  'rebate',
  'ewc_codes',
  'scheduled_frequency',
  'usage_unit',
  'unit_price',
  'purchase_cost',
  'commission_rate',
  'qty_per_unit',
  'qty_in_stock',
  'reorder_level',
  'tax_class',
  'website',
  'description',
  'is_active',
  'sales_start_date',
  'sales_end_date',
  'vtiger_product_id',
  'created_by',
  'created_at',
  'modified_by',
  'modified_at',
];

const SERVICE_FIELDS = [
  'service_no',
  'name',
  'category',
  'service_type',
  'unit',
  'usage_unit',
  'container',
  'container_type',
  'transport',
  'charge',
  'rebate',
  'scheduled_collection',
  'disposal_charge_per_tonne',
  'agreed_weight',
  'rental_per_day',
  'extra_lifts',
  'trans_and_service_charges',
  'doc_charge',
  'ea_note_charge',
  'wasted_journey_charge',
  'quantity',
  'quantities',
  'delivery_date',
  'qty_per_unit',
  'unit_price',
  'purchase_cost',
  'commission_rate',
  'tax_class',
  'website',
  'description',
  'is_active',
  'sales_start_date',
  'sales_end_date',
  'vtiger_service_id',
  'created_by',
  'created_at',
  'modified_by',
  'modified_at',
];

/** Vtiger's own fields do not all fit the app's columns, so text is flattened. */
const clean = (value) => {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/\r\n|\r|\n/g, ', ').replace(/\s+/g, ' ').trim();
  return text === '' ? null : text;
};

/** `vtiger_crmentity.description` is a mediumtext, the app column a text. */
const DESCRIPTION_LIMIT = 60000;
let truncated = 0;

const clip = (value, max = DESCRIPTION_LIMIT) => {
  const text = clean(value);
  if (text && text.length > max) {
    truncated += 1;
    return text.slice(0, max);
  }
  return text;
};

const decimal = (value) => (value === null || value === undefined ? null : Number(value));
const integer = (value) => (value === null || value === undefined ? 0 : Number(value));
/** Vtiger's 0/1 flags, read as this instance means them (1 = active). */
const bool = (value) => (Number(value) === 1 ? 1 : 0);
/**
 * DATE columns, kept as the plain `YYYY-MM-DD` text MySQL expects. The connections
 * below read with `dateStrings`, so a legacy DATE never passes through the driver's
 * local-timezone conversion (which would shift it by a day).
 */
const dateOnly = (value) => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
};

/** Which mapped cf column each field comes from, for the dry-run report. */
const PRODUCT_CF_FIELDS = [
  'product_type',
  'container',
  'container_type',
  'transport',
  'charge',
  'rebate',
  'ewc_codes',
  'scheduled_frequency',
];

const SERVICE_CF_FIELDS = [
  'container',
  'container_type',
  'transport',
  'charge',
  'rebate',
  'scheduled_collection',
  'disposal_charge_per_tonne',
  'agreed_weight',
  'rental_per_day',
];

/** `ewc_codes 21 · container_type 22 · …` — how many rows carry each mapped field. */
const cfSummary = (rows, fields) =>
  fields
    .map((field) => `${field} ${rows.filter((row) => row[field] !== null && row[field] !== undefined).length}`)
    .join(' · ');

loadEnv();

let app;
let vtiger;
try {
  // `dateStrings` keeps every legacy DATE/DATETIME exactly as Vtiger stored it.
  app = await mysql.createConnection({ ...newDbConfig(), dateStrings: true });
  vtiger = await mysql.createConnection({ ...vtigerDbConfig(), dateStrings: true });
} catch (err) {
  console.error(`❌ Could not connect to the databases: ${err.message}`);
  process.exit(1);
}

/** The app user behind a Vtiger owner/creator id, or null when there is none. */
function userFor(userIdByVtigerId, vtigerId) {
  if (!vtigerId) return null;
  return userIdByVtigerId.get(String(vtigerId)) ?? null;
}

/** One `vtiger_products` row (with its cf row and its crmentity row) as app columns. */
function productRow(source, users) {
  return {
    product_no: clean(source.product_no),
    name: clean(source.productname) ?? `Product ${source.productid}`,
    part_number: clean(source.productcode),
    category: clean(source.productcategory),
    manufacturer: clean(source.manufacturer),
    // cf_1032 is a multi-select: Vtiger separates its values with `|##|`.
    product_type: clip(source.cf_1032, 255),
    container: clip(source.cf_863, 255),
    container_type: clip(source.cf_1222, 100),
    transport: clip(source.cf_865, 255),
    charge: clip(source.cf_975, 100),
    rebate: clip(source.cf_977, 100),
    ewc_codes: clip(source.cf_1220, 100),
    scheduled_frequency: clip(source.cf_1226, 255),
    usage_unit: clean(source.usageunit),
    unit_price: decimal(source.unit_price) ?? 0,
    purchase_cost: decimal(source.purchase_cost),
    commission_rate: decimal(source.commissionrate) ?? 0,
    qty_per_unit: decimal(source.qty_per_unit) ?? 0,
    qty_in_stock: decimal(source.qtyinstock) ?? 0,
    reorder_level: integer(source.reorderlevel),
    tax_class: clean(source.taxclass),
    website: clean(source.website),
    description: clip(source.description),
    is_active: bool(source.discontinued),
    sales_start_date: dateOnly(source.sales_start_date),
    sales_end_date: dateOnly(source.sales_end_date),
    vtiger_product_id: source.productid,
    created_by: userFor(users, source.smcreatorid),
    created_at: source.createdtime,
    modified_by: userFor(users, source.modifiedby),
    modified_at: source.modifiedtime ?? source.createdtime,
    source: 'VTIGER',
  };
}

/** One `vtiger_service` row (with its cf row and its crmentity row) as app columns. */
function serviceRow(source, users) {
  return {
    service_no: clean(source.service_no),
    name: clean(source.servicename) ?? `Service ${source.serviceid}`,
    category: clean(source.servicecategory),
    service_type: clip(source.cf_1029, 255),
    unit: clip(source.cf_861, 100),
    usage_unit: clean(source.service_usageunit),
    container: clip(source.cf_857, 255),
    container_type: clip(source.cf_1304, 100),
    transport: clip(source.cf_859, 255),
    charge: clip(source.cf_981, 100),
    rebate: clip(source.cf_979, 100),
    // cf_1228 is a multi-select: Vtiger separates its values with `|##|`.
    scheduled_collection: clip(source.cf_1228, 255),
    disposal_charge_per_tonne: clip(source.cf_1268, 100),
    agreed_weight: clip(source.cf_1270, 100),
    rental_per_day: clip(source.cf_1272, 100),
    extra_lifts: clip(source.cf_1274, 100),
    trans_and_service_charges: clip(source.cf_1276, 100),
    doc_charge: clip(source.cf_1278, 100),
    ea_note_charge: clip(source.cf_1280, 100),
    wasted_journey_charge: clip(source.cf_1282, 100),
    quantity: decimal(source.cf_1230),
    quantities: decimal(source.cf_1234),
    delivery_date: dateOnly(source.cf_1232),
    qty_per_unit: decimal(source.qty_per_unit) ?? 0,
    unit_price: decimal(source.unit_price) ?? 0,
    purchase_cost: decimal(source.purchase_cost),
    commission_rate: decimal(source.commissionrate) ?? 0,
    tax_class: clean(source.taxclass),
    website: clean(source.website),
    description: clip(source.description),
    is_active: bool(source.discontinued),
    sales_start_date: dateOnly(source.sales_start_date),
    sales_end_date: dateOnly(source.sales_end_date),
    vtiger_service_id: source.serviceid,
    created_by: userFor(users, source.smcreatorid),
    created_at: source.createdtime,
    modified_by: userFor(users, source.modifiedby),
    modified_at: source.modifiedtime ?? source.createdtime,
    source: 'VTIGER',
  };
}

/** Inserts a new mirrored row, or refreshes the one already carrying that Vtiger id. */
async function writeRow({ table, fields, row, existingId }) {
  if (dryRun) return existingId ? 'updated' : 'inserted';

  if (existingId) {
    await app.query(
      `UPDATE \`${table}\` SET ${fields.map((field) => `\`${field}\` = ?`).join(', ')} WHERE id = ?`,
      [...fields.map((field) => row[field]), existingId]
    );
    return 'updated';
  }

  // `id` is generated here and `source` is stamped on insert only, so a row that is
  // later maintained in the app keeps `MANUAL`.
  const columns = ['id', ...fields, 'source'];
  await app.query(
    `INSERT INTO \`${table}\` (${columns.map((column) => `\`${column}\``).join(', ')})
     VALUES (${columns.map(() => '?').join(', ')})`,
    [uuidv4(), ...fields.map((field) => row[field]), row.source]
  );
  return 'inserted';
}


try {
  // The app accounts carry their Vtiger id, so a mirrored row can name the person
  // who created and last changed it in the legacy CRM.
  const [userRows] = await app.query(
    'SELECT id, vtiger_user_id FROM users WHERE vtiger_user_id IS NOT NULL'
  );
  const userIdByVtigerId = new Map(userRows.map((row) => [String(row.vtiger_user_id), row.id]));
  console.log(
    `👥 ${userIdByVtigerId.size} app users carry a Vtiger id${dryRun ? ' — DRY RUN, nothing will be written' : ''}`
  );

  // ------------------------------------------------------------------ products
  if (wants.products) {
    const [sources] = await vtiger.query(
      `SELECT p.*,
              cf.cf_1032, cf.cf_863, cf.cf_865, cf.cf_975, cf.cf_977, cf.cf_1220, cf.cf_1222, cf.cf_1226,
              e.description, e.createdtime, e.modifiedtime, e.smcreatorid, e.modifiedby
         FROM vtiger_products p
         JOIN vtiger_crmentity e ON e.crmid = p.productid AND e.deleted = 0
         LEFT JOIN vtiger_productcf cf ON cf.productid = p.productid
        ORDER BY p.productid`
    );
    const [stored] = await app.query(
      'SELECT id, vtiger_product_id FROM products WHERE vtiger_product_id IS NOT NULL'
    );
    const idByVtigerId = new Map(stored.map((row) => [String(row.vtiger_product_id), row.id]));

    console.log('\n=== Products (vtiger_products) ===');
    const mapped = sources.map((source) => productRow(source, userIdByVtigerId));
    let inserted = 0;
    let updated = 0;
    for (const row of mapped) {
      const existingId = idByVtigerId.get(String(row.vtiger_product_id)) ?? null;
      const outcome = await writeRow({ table: 'products', fields: PRODUCT_FIELDS, row, existingId });
      if (outcome === 'inserted') inserted += 1;
      else updated += 1;
    }
    const active = mapped.filter((row) => row.is_active === 1).length;
    console.log(`  ${String(mapped.length).padStart(4)} live rows (${active} active, ${mapped.length - active} inactive)`);
    console.log(`  ${String(inserted).padStart(4)} ${dryRun ? 'would be inserted' : 'inserted'}`);
    console.log(`  ${String(updated).padStart(4)} ${dryRun ? 'would be refreshed' : 'refreshed'}`);
    if (dryRun) {
      console.log(`  cf: ${cfSummary(mapped, PRODUCT_CF_FIELDS)}`);
      for (const row of mapped.slice(0, 2)) {
        console.log(
          `  sample → ${row.product_no ?? '—'} | ${row.name} | ${row.container_type ?? '—'} | EWC ${row.ewc_codes ?? '—'}`
        );
      }
    }
  }

  // ------------------------------------------------------------------ services
  if (wants.services) {
    const [sources] = await vtiger.query(
      `SELECT s.*,
              cf.cf_857, cf.cf_859, cf.cf_861, cf.cf_979, cf.cf_981, cf.cf_1029, cf.cf_1228, cf.cf_1230,
              cf.cf_1232, cf.cf_1234, cf.cf_1268, cf.cf_1270, cf.cf_1272, cf.cf_1274, cf.cf_1276, cf.cf_1278,
              cf.cf_1280, cf.cf_1282, cf.cf_1304,
              e.description, e.createdtime, e.modifiedtime, e.smcreatorid, e.modifiedby
         FROM vtiger_service s
         JOIN vtiger_crmentity e ON e.crmid = s.serviceid AND e.deleted = 0
         LEFT JOIN vtiger_servicecf cf ON cf.serviceid = s.serviceid
        ORDER BY s.serviceid`
    );
    const [stored] = await app.query(
      'SELECT id, vtiger_service_id FROM services WHERE vtiger_service_id IS NOT NULL'
    );
    const idByVtigerId = new Map(stored.map((row) => [String(row.vtiger_service_id), row.id]));

    console.log('\n=== Services (vtiger_service) ===');
    const mapped = sources.map((source) => serviceRow(source, userIdByVtigerId));
    let inserted = 0;
    let updated = 0;
    for (const row of mapped) {
      const existingId = idByVtigerId.get(String(row.vtiger_service_id)) ?? null;
      const outcome = await writeRow({ table: 'services', fields: SERVICE_FIELDS, row, existingId });
      if (outcome === 'inserted') inserted += 1;
      else updated += 1;
    }
    const active = mapped.filter((row) => row.is_active === 1).length;
    console.log(`  ${String(mapped.length).padStart(4)} live rows (${active} active, ${mapped.length - active} inactive)`);
    console.log(`  ${String(inserted).padStart(4)} ${dryRun ? 'would be inserted' : 'inserted'}`);
    console.log(`  ${String(updated).padStart(4)} ${dryRun ? 'would be refreshed' : 'refreshed'}`);
    if (dryRun) {
      console.log(`  cf: ${cfSummary(mapped, SERVICE_CF_FIELDS)}`);
      for (const row of mapped.slice(0, 2)) {
        console.log(
          `  sample → ${row.service_no ?? '—'} | ${row.name} | unit ${row.unit ?? '—'} | ${row.usage_unit ?? '—'}`
        );
      }
    }
  }


  // ----------------------------------------------------------------- quote no
  // The legacy quotes themselves are not imported, so the only thing left to check
  // is that the number the app will hand out cannot collide with a stored one.
  console.log('\n=== quote_no sequence ===');
  const [sequenceRows] = await app.query('SELECT prefix, next_value FROM number_sequences WHERE name = ?', [
    QUOTE_NO_SEQUENCE.name,
  ]);

  if (sequenceRows.length === 0) {
    console.log(`⚠️  no ${QUOTE_NO_SEQUENCE.name} sequence — run: npm run db:migrate-catalogue`);
  } else {
    const [storedNumbers] = await app.query('SELECT quote_no FROM quotes WHERE quote_no IS NOT NULL');
    const clashes = storedNumbers
      .map((row) => String(row.quote_no))
      .filter((value) => {
        const digits = value.replace(/[^0-9]/g, '');
        return digits !== '' && Number(digits) >= QUOTE_NO_SEQUENCE.start;
      });

    if (clashes.length > 0) {
      console.error(
        `❌ ${clashes.length} stored quote number(s) already reach into ` +
          `${QUOTE_NO_SEQUENCE.prefix}${QUOTE_NO_SEQUENCE.start}: ${clashes.slice(0, 5).join(', ')}`
      );
      console.error('   The sequence was left alone — raise it by hand before raising a quote in the app.');
      process.exitCode = 1;
    } else if (dryRun) {
      console.log(
        `⏭  would put the sequence at ${QUOTE_NO_SEQUENCE.prefix}${QUOTE_NO_SEQUENCE.start}` +
          ` (it is at '${sequenceRows[0].prefix}${sequenceRows[0].next_value}' now,` +
          ' and no stored number reaches into that range)'
      );
    } else {
      await app.query(
        'UPDATE number_sequences SET prefix = ?, next_value = GREATEST(next_value, ?) WHERE name = ?',
        [QUOTE_NO_SEQUENCE.prefix, QUOTE_NO_SEQUENCE.start, QUOTE_NO_SEQUENCE.name]
      );
      const [after] = await app.query('SELECT prefix, next_value FROM number_sequences WHERE name = ?', [
        QUOTE_NO_SEQUENCE.name,
      ]);
      console.log(
        `✅ ${QUOTE_NO_SEQUENCE.name}: ${sequenceRows[0].prefix}${sequenceRows[0].next_value}` +
          ` → ${after[0].prefix}${after[0].next_value}`
      );
    }
  }

  // ------------------------------------------------------------------ summary
  const [[counts]] = await app.query(
    `SELECT (SELECT COUNT(*) FROM products)    AS products,
            (SELECT COUNT(*) FROM services)    AS services,
            (SELECT COUNT(*) FROM quotes)      AS quotes,
            (SELECT COUNT(*) FROM quote_items) AS quote_items`
  );
  console.log(`\n📦 Catalogue: ${counts.products} products · ${counts.services} services`);
  console.log(`📄 Quotes:    ${counts.quotes} quotes · ${counts.quote_items} lines (not imported from Vtiger)`);
  if (truncated > 0) {
    console.log(`⚠️  ${truncated} description(s) were cut to ${DESCRIPTION_LIMIT} characters`);
  }

  console.log('\n🎉 Quote catalogue backfill complete.');
} catch (err) {
  console.error(`❌ Backfill failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await app.end();
  await vtiger.end();
}
