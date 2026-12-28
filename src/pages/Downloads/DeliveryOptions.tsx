import { useEffect, useId, useMemo, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  FolderOpen,
  ListMusic,
  Play,
  SlidersHorizontal,
  Trash2,
  X
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Select } from '@/components/ui/Select';
import { useFolderStore } from '@/store/folderStore';
import { useLibraryStore } from '@/store/libraryStore';
import { usePlaylistStore } from '@/store/playlistStore';
import { qualitySummary } from '@/lib/transferReport';
import { transferText } from '@/lib/intakeText';
import { canPlay, isRemote } from '@/lib/hybrid';
import { formatBytes } from '@/lib/mediaFormat';
import {
  candidate,
  checkSpace,
  cost,
  findCopy,
  getProfiles,
  messageOf,
  playSource,
  profilePlan,
  putProfiles,
  storeLink,
  type Destination,
  type Profile,
  type SpaceReport
} from '@/lib/onlineMedia';
import type { AnalyzeMeta, DownloadPlan, StandardChoice } from './types';
import './delivery.css';

type Target = 'audio' | 'video';
type FolderPair = Partial<Record<Target, string>>;
export type Delivery = Destination & {
  profile?: Profile;
  override?: StandardChoice;
  allowVersion?: boolean;
  blocked?: boolean;
  unavailable?: boolean;
  // Mixed expert selections share a playlist, never an implicit folder.
  folders?: FolderPair;
};

export const folderFor = (value: Delivery, kind: Target) =>
  value.folders ? value.folders[kind] : value.folderId;

export function Destinations({
  kind,
  value,
  onChange,
  collection = false,
  disabled = false,
  pair
}: {
  kind: Target;
  value: Destination;
  onChange: (value: Destination) => void;
  collection?: boolean;
  disabled?: boolean;
  pair?: { folders: FolderPair; change: (folders: FolderPair) => void };
}) {
  const { t } = useTranslation();
  const lists = usePlaylistStore((s) => s.playlists);
  const folders = useFolderStore((s) => s.folders);
  const kinds: Target[] = pair ? ['audio', 'video'] : [kind];
  return (
    <div className="delivery-destinations">
      <label>
        <span>{t('common.labels.playlist')}</span>
        <span className="k-field">
          <ListMusic aria-hidden />
          <Select
            aria-label={t('intake.playlist')}
            disabled={disabled}
            value={value.playlistId ?? ''}
            onChange={(e) =>
              onChange({ ...value, playlistId: e.target.value || undefined })
            }
          >
            <option value="">
              {t(collection ? 'intake.createList' : 'intake.noList')}
            </option>
            {value.playlistId &&
              !lists.some((p) => p.id === value.playlistId) && (
                <option value={value.playlistId} disabled>
                  {t('intake.invalidList')}
                </option>
              )}
            {lists.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </span>
      </label>
      {kinds.map((target) => {
        const compatible = folders.filter(
          (f) => f.kind === target || f.kind === 'mixed'
        );
        const label = pair
          ? t('intake.folderTarget') + ' · ' + t('common.labels.' + target)
          : t('intake.folderTarget');
        return (
          <label key={target}>
            <span>{pair ? label : t('intake.folder')}</span>
            <span className="k-field">
              <FolderOpen aria-hidden />
              <Select
                aria-label={label}
                disabled={disabled}
                value={(pair ? pair.folders[target] : value.folderId) ?? ''}
                onChange={(e) => {
                  const folderId = e.target.value || undefined;
                  if (pair)
                    pair.change({ ...pair.folders, [target]: folderId });
                  else onChange({ ...value, folderId });
                }}
              >
                <option value="">
                  {t(
                    target === 'audio'
                      ? 'intake.audioFolder'
                      : 'intake.videoFolder'
                  )}
                </option>
                {compatible.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </Select>
            </span>
          </label>
        );
      })}
    </div>
  );
}

export function useTransferSpace(
  kind: 'audio' | 'video',
  folderId: string | undefined,
  bytes: number,
  merging: boolean,
  active = true
) {
  const [space, setSpace] = useState<SpaceReport>();
  useEffect(() => {
    let alive = true;
    setSpace(undefined);
    if (!active) return;
    void checkSpace(kind, folderId, bytes, merging)
      .then((report) => {
        if (alive) setSpace(report);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [kind, folderId, bytes, merging, active]);
  return space;
}

function ProfileEditor({
  meta,
  choice,
  delivery,
  change,
  disabled
}: {
  meta: AnalyzeMeta;
  choice: StandardChoice;
  delivery: Delivery;
  change: (d: Delivery) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  const editorId = useId();
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [quality, setQuality] = useState('');
  const [fallback, setFallback] = useState<Profile['fallback']>('lower');
  const busy = disabled || saving;
  // A profile unavailable for today's source still keeps its own media type
  // and compatible destinations while the user edits the fallback.
  const profileKind = delivery.profile?.kind ?? choice.kind;
  const format = (
    delivery.profile?.format ??
    (profileKind === 'audio'
      ? (choice.plan.audioOutputFormat ?? 'original')
      : (choice.plan.format.displayExt ??
        choice.plan.format.containerExt ??
        'mp4'))
  ).toLowerCase();
  const heightInvalid =
    profileKind === 'video' &&
    !!quality &&
    (!Number.isInteger(Number(quality)) ||
      Number(quality) < 1 ||
      Number(quality) > 16384);
  const folders = useFolderStore((s) => s.folders);
  const lists = usePlaylistStore((s) => s.playlists);
  useEffect(() => {
    void getProfiles()
      .then(setProfiles)
      .catch(() => {});
  }, []);
  function apply(id: string, source = profiles) {
    setEditing(false);
    const profile = source.find((p) => p.id === id);
    if (!profile) {
      change({});
      return;
    }
    const plan = profilePlan(meta, profile);
    const folderMissing =
      !!profile.folderId &&
      !folders.some(
        (f) =>
          f.id === profile.folderId &&
          (f.kind === 'mixed' || f.kind === profile.kind)
      );
    const listMissing =
      !!profile.playlistId && !lists.some((l) => l.id === profile.playlistId);
    if (!plan || folderMissing || listMissing) {
      change({
        profile,
        unavailable: true,
        blocked: true,
        playlistId: listMissing ? undefined : profile.playlistId || undefined,
        folderId: folderMissing ? undefined : profile.folderId || undefined
      });
      return;
    }
    change({
      profile,
      folderId: profile.folderId || undefined,
      playlistId: profile.playlistId || undefined,
      override: {
        id: 'preset-' + profile.id,
        label: profile.name,
        kind: profile.kind,
        plan
      }
    });
  }
  function edit() {
    setName(delivery.profile?.name ?? '');
    setQuality(
      String(
        profileKind === 'video'
          ? ((delivery.profile
              ? delivery.profile.height
              : choice.plan.format.height) ?? '')
          : (delivery.profile?.bitrate ?? 192)
      )
    );
    setFallback(delivery.profile?.fallback ?? 'lower');
    setEditing(true);
  }
  async function save(remove = false) {
    if (busy || (!remove && (!name.trim() || heightInvalid))) return;
    const id = delivery.profile?.id ?? crypto.randomUUID();
    const profile: Profile = {
      id,
      name: name.trim(),
      format,
      kind: profileKind,
      height: profileKind === 'video' && quality ? Number(quality) : undefined,
      bitrate:
        profileKind === 'audio' && format === 'mp3'
          ? Number(quality)
          : undefined,
      playlistId: delivery.playlistId,
      folderId: delivery.folderId,
      fallback
    };
    const updated = profiles.filter((p) => p.id !== id);
    if (!remove) {
      if (updated.length >= 50) {
        toast.error(t('intake.maxProfiles'));
        return;
      }
      if (
        updated.some(
          (p) => p.name.trim().toLowerCase() === profile.name.toLowerCase()
        )
      ) {
        toast.error(t('intake.invalidProfile'));
        return;
      }
      updated.push(profile);
    }
    setSaving(true);
    try {
      await putProfiles(updated);
      setProfiles(updated);
      setEditing(false);
      if (remove) change({});
      else apply(id, updated);
      toast.success(
        t(remove ? 'intake.profileRemoved' : 'intake.profileSaved')
      );
    } catch (e) {
      toast.error(messageOf(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="delivery-profile">
      <div className="k-line flex-wrap">
        <span className="k-field grow">
          <SlidersHorizontal aria-hidden />
          <Select
            aria-label={t('intake.profile')}
            disabled={busy}
            value={delivery.profile?.id ?? ''}
            onChange={(e) => apply(e.target.value)}
          >
            <option value="">{t('intake.manual')}</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </span>
        <button
          type="button"
          className="k-button quiet"
          disabled={busy}
          aria-expanded={editing}
          aria-controls={editing ? editorId : undefined}
          onClick={() => {
            if (editing) setEditing(false);
            else edit();
          }}
        >
          {t(delivery.profile ? 'intake.editProfile' : 'intake.createProfile')}
        </button>
      </div>
      {delivery.unavailable && (
        <p role="alert">{t('intake.profileMismatch')}</p>
      )}
      {editing && (
        <fieldset
          id={editorId}
          disabled={busy}
          className="delivery-editor"
          aria-label={t(
            delivery.profile ? 'intake.editProfile' : 'intake.createProfile'
          )}
        >
          <label>
            {t('conversion.batch.name')}
            <span className="k-field">
              <input
                maxLength={60}
                placeholder={t('intake.nameHint')}
                dir="auto"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </span>
          </label>
          {profileKind === 'video' ? (
            <label>
              {t('intake.height')}
              <span className="k-field">
                <input
                  min="1"
                  max="16384"
                  aria-invalid={heightInvalid}
                  type="number"
                  placeholder={t('intake.asSource')}
                  value={quality}
                  onChange={(e) => setQuality(e.target.value)}
                />
              </span>
            </label>
          ) : (
            format === 'mp3' && (
              <label>
                {t('intake.mp3Rate')}
                <span className="k-field">
                  <Select
                    aria-label={t('intake.mp3Rate')}
                    value={quality}
                    onChange={(e) => setQuality(e.target.value)}
                  >
                    {[96, 128, 160, 192, 256, 320].map((n) => (
                      <option key={n} value={n}>
                        {n} kb/s
                      </option>
                    ))}
                  </Select>
                </span>
              </label>
            )
          )}
          <label>
            {t('intake.fallback')}
            <span className="k-field">
              <Select
                aria-label={t('intake.fallback')}
                value={fallback}
                onChange={(e) =>
                  setFallback(e.target.value as Profile['fallback'])
                }
              >
                <option value="lower">{t('intake.lower')}</option>
                <option value="nearest">{t('intake.nearest')}</option>
                <option value="strict">{t('intake.strict')}</option>
              </Select>
            </span>
          </label>
          <div className="k-wrap">
            <button
              type="button"
              className="k-button primary"
              disabled={!name.trim() || heightInvalid}
              onClick={() => void save()}
            >
              <Check aria-hidden />
              {t('common.actions.save')}
            </button>
            {delivery.profile && (
              <button
                type="button"
                className="k-icon"
                title={t('intake.removeProfile')}
                aria-label={t('intake.removeProfile')}
                onClick={() => void save(true)}
              >
                <Trash2 />
              </button>
            )}
            <button
              type="button"
              className="k-icon"
              title={t('common.actions.cancel')}
              aria-label={t('common.actions.cancel')}
              onClick={() => setEditing(false)}
            >
              <X />
            </button>
          </div>
          {heightInvalid && <p role="alert">{t('intake.invalidProfile')}</p>}
        </fieldset>
      )}
    </div>
  );
}

export function DeliveryOptions({
  url,
  meta,
  choice,
  value,
  change,
  disabled,
  onFinish,
  expert = false
}: {
  url: string;
  meta: AnalyzeMeta;
  choice: StandardChoice;
  value: Delivery;
  change: (d: Delivery) => void;
  disabled: boolean;
  onFinish: () => void;
  expert?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const linkHelpId = useId();
  const [pending, setPending] = useState(false);
  const { plan } = choice;
  const kind =
    value.unavailable && value.profile ? value.profile.kind : choice.kind;
  const items = useLibraryStore((s) => s.items);
  const link = useMemo(() => {
    try {
      return candidate(meta, kind, url);
    } catch {
      return undefined;
    }
  }, [meta, kind, url]);
  const existing = useMemo(
    () => (link ? findCopy(link, items) : undefined),
    [link, items]
  );
  const totals = cost(meta, plan);
  const space = useTransferSpace(
    kind,
    value.folderId,
    totals.bytes,
    !!plan.audioId || !!plan.isConversion,
    !value.unavailable
  );
  const short = !!(
    space &&
    space.available != null &&
    space.required > space.available
  );
  const busy = disabled || pending;
  const duplicate = !!existing && !isRemote(existing) && !value.allowVersion;
  const folders = useFolderStore((s) => s.folders);
  useEffect(() => {
    const blocked = short || duplicate || pending || !!value.unavailable;
    const clear =
      value.folderId &&
      !folders.some(
        (f) =>
          f.id === value.folderId && (f.kind === kind || f.kind === 'mixed')
      );
    if (clear || blocked !== !!value.blocked)
      change({
        ...value,
        blocked,
        folderId: clear ? undefined : value.folderId
      });
  }, [short, duplicate, pending, change, value, kind, folders]);
  const bytes = (n: number) => formatBytes(n, i18n.language);
  async function action(type: 'save' | 'play' | 'classify') {
    if (!link) return;
    setPending(true);
    try {
      if (type === 'play') {
        await playSource(link, existing);
      } else if (type === 'classify' && existing && value.playlistId) {
        await usePlaylistStore
          .getState()
          .edit({ action: 'add', id: value.playlistId, ids: [existing.id] });
        toast.success(t('intake.fileClassified'));
      } else {
        await storeLink(link, value.playlistId, existing?.id);
        toast.success(t('intake.linkSaved'));
      }
      onFinish();
    } catch (e) {
      toast.error(messageOf(e));
    } finally {
      setPending(false);
    }
  }
  const target = value.profile?.height ?? value.profile?.bitrate;
  const resolution = qualitySummary(
    kind,
    {
      target,
      source:
        kind === 'video'
          ? plan.format.height
          : plan.format.abr || plan.format.tbr,
      silent: plan.videoOnly
    },
    undefined,
    transferText,
    false
  );
  const source = plan.format.protocol ?? '';
  const format = /m3u8/i.test(source)
    ? 'HLS'
    : /dash/i.test(source)
      ? 'DASH'
      : '';
  return (
    <div className="delivery-options">
      {!expert && (
        <ProfileEditor
          meta={meta}
          choice={choice}
          delivery={value}
          change={change}
          disabled={busy}
        />
      )}
      <Destinations
        kind={kind}
        value={value}
        onChange={(d) => change({ ...value, ...d })}
        disabled={busy}
      />
      {!value.unavailable && (
        <>
          <p className="k-muted k-text" role="status">
            {[
              format,
              resolution,
              totals.bytes
                ? (totals.approximate ? '≈ ' : '') + bytes(totals.bytes)
                : t('intake.sizeUnknown'),
              totals.bytes && totals.unknown ? t('intake.oneUnknown') : null,
              space && totals.bytes
                ? t('intake.spaceRequired', { size: bytes(space.required) })
                : null,
              space?.available != null
                ? t('intake.spaceFree', { size: bytes(space.available) })
                : null
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {short && <p role="alert">{t('intake.short')}</p>}
          {existing && (
            <div className="delivery-existing">
              <strong>
                {t(
                  isRemote(existing) ? 'intake.knownLink' : 'intake.knownCopy'
                )}
              </strong>
              <span dir="auto">{existing.title}</span>
              {!isRemote(existing) && (
                <button
                  className="k-button"
                  disabled={busy}
                  aria-pressed={!!value.allowVersion}
                  onClick={() =>
                    change({ ...value, allowVersion: !value.allowVersion })
                  }
                >
                  {t(
                    value.allowVersion
                      ? 'intake.cancelVersion'
                      : 'intake.otherVersion'
                  )}
                </button>
              )}
            </div>
          )}
          {link && (!existing || !existing.savedLink) && (
            <p id={linkHelpId} className="k-muted k-text">
              {t('intake.linkOnly')}
            </p>
          )}
          {link ? (
            <div className="k-wrap">
              <button
                className="k-button"
                disabled={busy || (!!existing && !canPlay(existing))}
                onClick={() => void action('play')}
              >
                <Play aria-hidden />
                {t(
                  existing && !isRemote(existing)
                    ? 'intake.playCopy'
                    : kind === 'audio'
                      ? 'intake.listen'
                      : 'library.actions.play'
                )}
              </button>
              {(!existing || !existing.savedLink) && (
                <button
                  className="k-button"
                  disabled={busy}
                  aria-describedby={linkHelpId}
                  onClick={() => void action('save')}
                >
                  <BookmarkPlus aria-hidden />
                  {t(existing ? 'intake.saveLink' : 'intake.toLibrary')}
                </button>
              )}
              {existing && (
                <button
                  className="k-button"
                  disabled={busy || !value.playlistId}
                  title={value.playlistId ? undefined : t('intake.chooseList')}
                  onClick={() => void action('classify')}
                >
                  <ListMusic aria-hidden />
                  {t(
                    isRemote(existing)
                      ? 'intake.classifyLink'
                      : 'intake.classifyCopy'
                  )}
                </button>
              )}
            </div>
          ) : (
            <p className="k-muted">{t('intake.temporary')}</p>
          )}
        </>
      )}
    </div>
  );
}

export function planChoice(plan: DownloadPlan): StandardChoice {
  return {
    kind: plan.format.kind === 'audio' ? 'audio' : 'video',
    label: plan.format.formatNote ?? '',
    id: plan.format.formatId,
    plan
  };
}
