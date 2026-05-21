export function isInternalEmail(email: string): boolean {
  return email.endsWith("@minimus.internal");
}
