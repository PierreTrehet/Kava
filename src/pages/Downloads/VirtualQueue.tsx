import { Virtuoso } from 'react-virtuoso';
import type { ReactNode } from 'react';
import type { QueueItem } from './types';

export default function VirtualQueue({
  items,
  renderRow
}: {
  items: QueueItem[];
  renderRow: (item: QueueItem) => ReactNode;
}) {
  return (
    <Virtuoso
      className="h-full min-h-0 pr-1"
      style={{ height: '100%' }}
      data={items}
      computeItemKey={(_, item) => item.id}
      increaseViewportBy={{ top: 240, bottom: 480 }}
      overscan={240}
      itemContent={(_, item) => renderRow(item)}
    />
  );
}
