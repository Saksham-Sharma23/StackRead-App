/**
 * Passwords for protected PDFs, by file id, for this session only.
 *
 * Password-protected PDFs could not be opened at all: pdfium reported
 * "Password required or incorrect password" and the reader showed that as an
 * error ([AUDIT5 A16](../../AUDIT5.md)). The reader now asks, and keeps the
 * answer here so that swiping away and back, the text view and find-in-document
 * do not ask again.
 *
 * ## Why memory, and nothing else
 *
 * A PDF is protected because what is in it is private: a bank statement, a
 * payslip, a medical report. Its password is the one thing guarding it, so it
 * is never written down. Not to MMKV, which is a plain file in the app's data
 * directory. Not to the index, and so not into a backup that gets shared. It
 * lives as long as the process, which is long enough to read the document and
 * short enough that a phone left unlocked tomorrow does not open it without
 * asking.
 *
 * Id-keyed, so it is cleared through `storage/lifecycle.ts` like every other
 * such cache (CLAUDE.md §7). A restore keeps ids but may change what they
 * mean, and a stale password would be offered to the wrong file.
 *
 * No imports, so the tests run it directly.
 */

const passwords = new Map<string, string>()

export function getPdfPassword(fileId: string): string | undefined {
  return passwords.get(fileId)
}

/** Remembers a password that opened the document, for the rest of the session. */
export function setPdfPassword(fileId: string, password: string): void {
  passwords.set(fileId, password)
}

export function forgetPdfPassword(fileId: string): void {
  passwords.delete(fileId)
}

export function clearPdfPasswords(): void {
  passwords.clear()
}

/*
 * The same store serves protected Word and Excel files (AUDIT5): a password is
 * a password, kept the same way for the same reasons. These names say so at
 * the places that are not about PDFs.
 */
export const getFilePassword = getPdfPassword
export const setFilePassword = setPdfPassword
export const forgetFilePassword = forgetPdfPassword

/** Whether pdfium's error means "a password is needed, or the one given was wrong". */
export function isPasswordError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  // react-native-pdf's text, from pdfium's FPDF_ERR_PASSWORD, and the text
  // module's PdfPasswordException.
  return /password/i.test(message)
}
