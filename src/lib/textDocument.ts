import { isTauri, invoke } from '@tauri-apps/api/core';

export type TextDocument = { path: string; content: string };
const extensions = {
  batch: ['txt'],
  playlist: ['m3u8', 'm3u'],
  captions: ['srt', 'vtt'],
  backup: ['json'],
  notes: ['md', 'txt'],
  report: ['txt'],
  transcript: ['vtt', 'txt']
};
type Kind = keyof typeof extensions;

export async function readText(kind: Kind): Promise<TextDocument | undefined> {
  if (isTauri())
    return (
      (await invoke<TextDocument | null>('document_open', { kind })) ??
      undefined
    );
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = extensions[kind].map((ext) => '.' + ext).join(',');
    input.oncancel = () => resolve(undefined);
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return resolve(undefined);
      if (file.size > 16 * 1024 * 1024)
        return reject(new Error('Document supérieur à 16 Mio.'));
      try {
        resolve({ path: file.name, content: await file.text() });
      } catch (error) {
        reject(error);
      }
    };
    input.click();
  });
}
export async function saveText(
  kind: Kind,
  name: string,
  content: string | ((path: string) => string)
) {
  if (isTauri()) {
    const destination = await invoke<{ path: string; token: string } | null>(
      'document_destination',
      { kind, name }
    );
    if (!destination) return;
    const text =
      typeof content === 'function' ? content(destination.path) : content;
    await invoke('document_write', { token: destination.token, content: text });
    return destination.path;
  }
  const text = typeof content === 'function' ? content(name) : content;
  const url = URL.createObjectURL(
    new Blob([text], { type: 'text/plain;charset=utf-8' })
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  return name;
}
