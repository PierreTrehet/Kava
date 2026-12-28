// Treat arbitrary names from pages or file tags as untrusted metadata.
// The actual file line in a local playlist is written separately and by choice.
const privateText =
  /(?:\b(?:https?|ftp|file|data|content|blob):|:\/|www\.|\\|\.\.\/|(?:^|\s)\/\S+|kava1\||bearer\s+|(?:key|jwt|auth|sig|expires|credential|ticket|csrf|policy|x-amz-[a-z-]+|x-goog-[a-z-]+)\s*=|\beyJ[\w-]+\.[\w-]+\.[\w-]+)/i;
const privateField =
  /(?:cookie|password|token|authorization|secret|signature|apikey|accesskey|session(?:id)?)[:=]/i;

export function containsPrivateText(value: string) {
  let current = value;
  for (let depth = 0; ; depth++) {
    const normalized = current.normalize('NFKC');
    current = normalized.replace(/[\p{Cc}\p{Cf}]/gu, '');
    if (
      (current !== normalized && privateText.test(normalized)) ||
      privateText.test(current) ||
      privateField.test(current.replace(/[\s_-]/g, ''))
    )
      return true;
    if (!/%[\da-f]{2}/i.test(current)) return false;
    if (depth === 3) return true;
    // Inspect UTF-8 escapes without modifying the label itself. Preserve
    // literal '+' and '&', and tolerate a stray '%' elsewhere in the text.
    const encoded = current.replaceAll('+', '%2B').replaceAll('&', '%26');
    current = new URLSearchParams('text=' + encoded).get('text') ?? '';
  }
}

export function safeMetadata(value: string, hidden = 'Contenu masqué') {
  const oneLine = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim();
  return containsPrivateText(value) || containsPrivateText(oneLine)
    ? hidden
    : oneLine;
}
