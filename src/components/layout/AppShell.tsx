import {
  useCallback,
  useEffect,
  useState,
  type ReactNode,
  type CSSProperties
} from 'react';
import { cn } from '@/lib/cn';
import { useShortcut } from '@/hooks/useShortcut';
import {
  readDisplaySetting,
  saveDisplaySetting
} from '@/pages/Library/libraryView';
import type { AppView } from '@/types/app';
import { SidebarNav } from './SidebarNav';
import { initialRailWidth, RailResize } from './RailResize';
import './shell.css';

type AppShellProps = {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  content: ReactNode;
  footerPlayer: ReactNode;
  video: ReactNode;
  videoForeground: boolean;
  mini: boolean;
};

export function AppShell({
  activeView,
  onNavigate,
  content,
  footerPlayer,
  video,
  videoForeground,
  mini
}: AppShellProps) {
  const [compact, setCompact] = useState(() => {
    const preference = readDisplaySetting('sidebar');
    return preference ? preference === 'compact' : window.innerWidth < 1000;
  });
  const [narrow, setNarrow] = useState(
    () => window.matchMedia('(max-width:760px)').matches
  );
  const [width, resize] = useState(initialRailWidth);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const breakpoint = window.matchMedia('(max-width:760px)');
    const resize = () => {
      setExpanded(false);
      setNarrow(breakpoint.matches);
    };
    breakpoint.addEventListener('change', resize);
    return () => breakpoint.removeEventListener('change', resize);
  }, []);
  const collapsed = narrow ? !expanded : compact;
  const overlay = narrow && expanded;
  const navigate = useCallback(
    (target: AppView) => {
      setExpanded(false);
      onNavigate(target);
    },
    [onNavigate]
  );
  useEffect(() => {
    setExpanded(false);
  }, [activeView, mini]);
  const toggle = useCallback(() => {
    if (mini) return;
    if (narrow) {
      setExpanded((value) => !value);
      return;
    }
    setCompact(!collapsed);
    saveDisplaySetting('sidebar', collapsed ? 'expanded' : 'compact');
  }, [collapsed, mini, narrow]);
  useShortcut('ctrl+b', toggle);
  useShortcut('escape', () => {
    if (overlay) setExpanded(false);
  });
  return (
    <div
      style={
        !narrow && width !== null
          ? ({ '--preferred-rail': width + 'px' } as CSSProperties)
          : undefined
      }
      className={cn('kava-shell', collapsed && 'is-compact', mini && 'is-mini')}
    >
      <div className="kava-workspace" inert={mini}>
        {overlay && (
          <div
            aria-hidden
            className="rail-shade"
            onClick={() => setExpanded(false)}
          />
        )}
        <SidebarNav
          activeView={activeView}
          onNavigate={navigate}
          collapsed={collapsed}
          onToggle={toggle}
          separator={
            !collapsed && !narrow && !mini ? (
              <RailResize width={width} resize={resize} collapse={toggle} />
            ) : null
          }
        />
        <main inert={overlay}>{content}</main>
      </div>
      <footer hidden={videoForeground} inert={videoForeground}>
        {footerPlayer}
      </footer>
      {video}
    </div>
  );
}
