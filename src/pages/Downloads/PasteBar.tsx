import { useRef } from 'react';
import { Clipboard, Link2, LoaderCircle, Search, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

type Props = {
  value: string;
  analyzing: boolean;
  downloadBusy: boolean;
  onValueChange: (value: string) => void;
  onBatch: (text: string) => void;
  onAnalyze: () => void;
  action?: string;
};
export function PasteBar({
  value,
  analyzing,
  downloadBusy,
  onValueChange,
  onBatch,
  onAnalyze,
  action
}: Props) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const loading = analyzing || downloadBusy;
  return (
    <form
      aria-busy={loading}
      className="k-line transfer-input"
      onSubmit={(event) => {
        event.preventDefault();
        if (!loading && value.trim()) onAnalyze();
      }}
    >
      <div className="k-field">
        <Link2 aria-hidden />
        <input
          id="media-link"
          type="url"
          ref={input}
          dir="ltr"
          spellCheck={false}
          autoComplete="off"
          maxLength={8192}
          disabled={downloadBusy}
          value={value}
          aria-label={t('downloads.pasteBar.label')}
          placeholder={t('downloads.pasteBar.label')}
          onChange={(event) => onValueChange(event.target.value)}
          onPaste={(event) => {
            const text = event.clipboardData.getData('text/plain').trim();
            if (/[\r\n]/.test(text)) {
              event.preventDefault();
              onBatch(text);
            }
          }}
        />
        {value ? (
          <button
            type="button"
            disabled={downloadBusy}
            aria-label={t('downloads.queue.actions.remove')}
            className="k-icon"
            onClick={() => {
              onValueChange('');
              input.current?.focus();
            }}
          >
            <X />
          </button>
        ) : (
          navigator.clipboard && (
            <button
              type="button"
              className="k-icon"
              title={t('manager.paste') + ' · Ctrl+V'}
              aria-label={t('manager.paste')}
              onClick={async () => {
                try {
                  const text = (await navigator.clipboard.readText()).trim();
                  if (/[\r\n]/.test(text)) onBatch(text);
                  else onValueChange(text.slice(0, 8192));
                } catch {
                  input.current?.focus();
                  input.current?.setAttribute('placeholder', 'Ctrl+V');
                }
              }}
            >
              <Clipboard />
            </button>
          )
        )}
      </div>
      <button
        type="submit"
        className="k-button primary"
        disabled={loading || !value.trim()}
      >
        {loading ? (
          <LoaderCircle aria-hidden className="animate-spin" />
        ) : (
          <Search aria-hidden />
        )}
        {analyzing
          ? t('downloads.pasteBar.analyzing')
          : action || t('downloads.hero.analyze')}
      </button>
    </form>
  );
}
