'use client';

import { useState, type ReactNode } from 'react';

import { DocumentDropOverlay, useDocumentDrop } from '@/components/document/document-drop';
import { DocumentUploadModal } from '@/components/document/document-upload-dialog';
import { documentTitleFromFile } from '@/lib/document-file';

/**
 * The documents index as a drop target.
 *
 * Every other way of filing a document starts somewhere that already knows the customer;
 * this screen does not, so a dropped file opens the same dialog the "Upload document"
 * button does and the form asks whose file it is. The title is taken from the file's name
 * — `public-liability-certificate.pdf` arrives as "public liability certificate" — because
 * that is the one field nobody wants to retype.
 *
 * `children` is the page itself, passed straight through so the page stays a Server
 * Component.
 */
export function DocumentsDropArea({ children }: { children: ReactNode }) {
  const [dropped, setDropped] = useState<{ file: File; title: string } | null>(null);

  const { dragging, dropProps } = useDocumentDrop((file) =>
    setDropped({ file, title: documentTitleFromFile(file.name) })
  );

  return (
    <div className="relative flex h-full min-h-0 flex-col gap-4" {...dropProps}>
      {children}

      <DocumentDropOverlay show={dragging && dropped === null} label="Drop to upload this document" />

      {dropped ? (
        <DocumentUploadModal
          key={`${dropped.file.name}-${dropped.file.lastModified}`}
          initialFile={dropped.file}
          initialTitle={dropped.title}
          onClose={() => setDropped(null)}
        />
      ) : null}
    </div>
  );
}
