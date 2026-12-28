import { useTranslation } from 'react-i18next';
import type { NetworkAdapter } from './model';
import { isolate } from './labels';

export function networkLabel(
  item: NetworkAdapter,
  virtual: string,
  address = item.address
) {
  const kind = { wifi: 'Wi-Fi', ethernet: 'Ethernet', virtual, other: '' }[
    item.kind
  ];
  return kind ? kind + ' · ' + address : address;
}

export function NetworkAddress({
  adapters,
  address,
  choose
}: {
  adapters: NetworkAdapter[];
  address: string;
  choose: (value: string) => void;
}) {
  const { t } = useTranslation();
  const current = adapters.find((item) => item.address === address);
  const label = t('link.virtualNetwork');
  return (
    <label className="nearby-address">
      <span>{t('link.networkAddress')}</span>
      <select
        aria-label={t('link.networkAddress')}
        dir="ltr"
        value={address}
        onChange={(e) => choose(e.target.value)}
      >
        {adapters.map((item) => (
          <option key={item.address} value={item.address}>
            {networkLabel(item, label)}
          </option>
        ))}
      </select>
      {current?.name &&
        !networkLabel(current, label).startsWith(current.name + ' · ') && (
          <span className="nearby-note">{isolate(current.name)}</span>
        )}
      {current?.kind === 'virtual' && (
        <span className="nearby-warning" role="status">
          {t('link.virtualHint')}
        </span>
      )}
    </label>
  );
}
