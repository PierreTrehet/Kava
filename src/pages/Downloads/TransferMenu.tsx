import { moveTransfer } from './TransferPlanner';
import { ChevronFirst } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Copy,
  Ellipsis,
  SlidersHorizontal,
  FolderPlus,
  ListMusic,
  ListX,
  Wrench,
  X,
  type LucideIcon
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { QueueItem } from './types';
import {
  copyTransferLink,
  isClosed,
  runAction,
  transferAction,
  type TransferCommands
} from './TransferStatus';

type Props = { item: QueueItem; actions: TransferCommands };
type Command = {
  Icon: LucideIcon;
  label: string;
  run: () => Promise<void> | void;
  destructive?: boolean;
};

export function TransferMenu({ item, actions }: Props) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const focusEnd = useRef(false);
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    const menu = popup.current;
    const button = trigger.current;
    if (!open || !menu || !button) return;
    const position = () => {
      const rect = button.getBoundingClientRect();
      if (!rect.width || rect.bottom < 0 || rect.top > innerHeight) {
        setOpen(false);
        return;
      }
      const x =
        document.dir === 'rtl' ? rect.left : rect.right - menu.offsetWidth;
      const y =
        rect.bottom + 5 + menu.offsetHeight <= innerHeight - 8
          ? rect.bottom + 5
          : rect.top - menu.offsetHeight - 5;
      menu.style.left =
        Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8)) + 'px';
      menu.style.top = Math.max(8, y) + 'px';
    };
    position();
    const focus = () => {
      if (!menu.contains(document.activeElement))
        menu
          .querySelector<HTMLButtonElement>(
            focusEnd.current ? 'button:last-of-type' : 'button'
          )
          ?.focus({ preventScroll: true });
    };
    focus();
    const observer = new ResizeObserver(() => {
      position();
      focus();
    });
    observer.observe(menu);
    observer.observe(button);
    const outside = (e: Event) => {
      if (
        !menu.contains(e.target as Node) &&
        !button.contains(e.target as Node)
      )
        setOpen(false);
    };
    const onScroll = (e: Event) => {
      if (!menu.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', position);
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', position);
    };
  }, [open, i18n.language]);

  function commands() {
    const list: Command[] = [];
    const primary = transferAction(item, actions, t);
    if (primary && item.state !== 'postprocessing') list.push(primary);
    if (item.state === 'queued')
      list.push({
        Icon: ChevronFirst,
        label: t('intake.priority'),
        run: () => void moveTransfer(item.id)
      });
    if (item.state === 'completed') {
      list.push({
        Icon: ListMusic,
        label: t('downloads.queue.actions.associatePlaylist'),
        run: () => actions.onPlaylist(item)
      });
      list.push({
        Icon: FolderPlus,
        label: t('downloads.queue.actions.associateFolder'),
        run: () => actions.onFolder(item)
      });
    }
    if (item.state === 'error' || item.state === 'canceled')
      list.push({
        Icon: SlidersHorizontal,
        label: t('intake.retryQuality'),
        run: () => {
          window.dispatchEvent(new CustomEvent('kava:retry', { detail: item }));
        }
      });
    if (item.state === 'error')
      list.push({
        Icon: Wrench,
        label: t('manager.tools'),
        run: actions.onOpenTools
      });
    if (item.url)
      list.push({
        Icon: Copy,
        label: t('manager.copyLink'),
        run: () => copyTransferLink(item)
      });
    list.push(
      isClosed(item)
        ? {
            Icon: ListX,
            label: t('manager.removeQueue'),
            run: () => actions.onClean(item.id),
            destructive: true
          }
        : {
            Icon: X,
            label: t('downloads.queue.actions.cancel'),
            run: () => actions.onCancel(item.id),
            destructive: true
          }
    );
    return list;
  }

  return (
    <>
      <button
        type="button"
        className="k-icon"
        ref={trigger}
        title={t('manager.more')}
        aria-label={t('manager.more')}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          focusEnd.current = false;
          setOpen(!open);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            focusEnd.current = event.key === 'ArrowUp';
            setOpen(true);
          }
        }}
      >
        <Ellipsis />
      </button>
      {open &&
        createPortal(
          <div
            className="transfer-menu"
            role="menu"
            id={id}
            ref={popup}
            aria-label={item.meta?.title || item.url}
            onKeyDown={(event) => {
              const key = event.key;
              if (key === 'Tab') {
                close();
                return;
              }
              if (
                !['ArrowUp', 'ArrowDown', 'Home', 'End', 'Escape'].includes(key)
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              if (key === 'Escape') return close();
              const items = Array.from(
                event.currentTarget.querySelectorAll('button')
              );
              const current = items.indexOf(
                document.activeElement as HTMLButtonElement
              );
              items[
                key === 'Home'
                  ? 0
                  : key === 'End'
                    ? items.length - 1
                    : (current + (key === 'ArrowUp' ? -1 : 1) + items.length) %
                      items.length
              ]?.focus();
            }}
          >
            {commands().map(({ Icon, label, run, destructive }) => (
              <button
                type="button"
                key={label}
                role="menuitem"
                tabIndex={-1}
                data-danger={destructive}
                onClick={() => {
                  close();
                  void runAction(run);
                }}
              >
                <Icon aria-hidden />
                {label}
              </button>
            ))}
          </div>,
          document.body
        )}
    </>
  );
}
