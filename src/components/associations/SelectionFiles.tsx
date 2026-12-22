import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MediaArtwork } from '@/components/media/MediaArtwork';

export type FileSummary = {
  id: string;
  title: string;
  kind: 'audio' | 'video';
  path?: string | null;
  artworkPath?: string | null;
  sizeBytes?: number | null;
};

export function SelectionFiles({ items }: { items: FileSummary[] }) {
  const { t } = useTranslation();
  const [limit, setLimit] = useState(20);
  return (
    <div className="file-review">
      <ul className="k-row-list">
        {items.slice(0, limit).map((file) => (
          <li key={file.id}>
            <span>
              <MediaArtwork
                title={file.title}
                kind={file.kind}
                mediaPath={file.path}
                source={file.artworkPath}
                revision={file.sizeBytes ?? undefined}
              />
            </span>
            <div className="min-w-0">
              <strong dir="auto">{file.title}</strong>
              <p className="k-muted k-text" dir="ltr">
                {file.path}
              </p>
            </div>
          </li>
        ))}
      </ul>
      {items.length > limit && (
        <button
          type="button"
          className="k-button quiet"
          onClick={() => setLimit((v) => v + 50)}
        >
          {t('manager.showMore')} · {items.length - limit}
        </button>
      )}
    </div>
  );
}
