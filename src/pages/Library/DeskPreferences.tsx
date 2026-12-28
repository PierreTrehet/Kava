import { useTranslation } from 'react-i18next';
import { EyeOff, History } from 'lucide-react';
import { useDesk, type Landing } from '@/store/deskStore';
import { ConfirmChoice } from './LibraryTools';
import { useState } from 'react';

export function DeskPreferences() {
  const { t } = useTranslation();
  const { landing, record, discreet, privacy, set, history } = useDesk();
  const [ask, setAsk] = useState(false);
  return (
    <div className="tools-body">
      <div className="k-line">
        <h3 className="k-minor">{t('desk.startup')}</h3>
        <select
          aria-label={t('desk.startScreen')}
          value={landing}
          onChange={(e) => set({ landing: e.target.value as Landing })}
        >
          <option value="downloads">{t('appShell.nav.downloads.label')}</option>
          <option value="library">{t('appShell.nav.library.label')}</option>
          <option value="resume">{t('manager.resume')}</option>
        </select>
      </div>
      <div className="k-line">
        <label>
          <input
            type="checkbox"
            checked={record}
            disabled={discreet}
            onChange={(e) => set({ record: e.target.checked })}
          />
          <History size={17} />
          {t('desk.record')}
        </label>
        {history.length > 0 && (
          <button className="k-button quiet" onClick={() => setAsk(true)}>
            {t('desk.clearHistory')}
          </button>
        )}
      </div>
      {ask && (
        <ConfirmChoice
          question={t('desk.clearQuestion')}
          action={t('desk.clear')}
          accept={() => {
            set({ history: [] });
            setAsk(false);
          }}
          cancel={() => setAsk(false)}
        />
      )}
      <div className="tools-box">
        <label>
          <input
            type="checkbox"
            checked={discreet}
            onChange={(e) => privacy(e.target.checked)}
          />
          <EyeOff size={17} />
          <strong>{t('desk.private')}</strong>
        </label>
        <p className="k-muted">{t('desk.privateDetails')}</p>
      </div>
    </div>
  );
}
