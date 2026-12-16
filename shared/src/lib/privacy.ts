// macOS privacy protection (D52): a command that reads Desktop, Documents, Downloads, iCloud Drive,
// a removable or network volume, or the person's own Library without the app's permission fails
// with "Operation not permitted". The same words also come from locked files and system-protected
// places (/System/Library, /Library), so the bar is only offered when the command or its folder
// points at a place macOS asks the person about. Movies, Music and Pictures are not among them.

const PROTECTED_PLACE = /(^|[\\/"'\s~])(Desktop|Documents|Downloads|Mobile Documents|iCloud Drive|Volumes)([\\/"'\s]|$)/;
const OWN_LIBRARY = /(^|[\s"'=])(~|\/Users\/[^/\s"']+)\/Library([\\/"'\s]|$)/;

export function looksLikeMacPrivacyBlock(outputLines: readonly string[], command: string, cwd: string): boolean {
  if (!outputLines.some((l) => /operation not permitted/i.test(l))) return false;
  const where = cwd + "/";
  return PROTECTED_PLACE.test(command) || PROTECTED_PLACE.test(where) || OWN_LIBRARY.test(command) || OWN_LIBRARY.test(where);
}
