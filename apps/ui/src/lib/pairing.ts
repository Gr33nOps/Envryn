/** Returns what is wrong with the connection details, or null. */
export function joinDetailsError(address: string, port: string, code: string): string | null {
  if (!address.trim()) return "Enter the address shown on the other device.";
  if (!/^\d{1,5}$/.test(port.trim()) || Number(port) < 1 || Number(port) > 65535) {
    return "Enter the port shown on the other device, a number from 1 to 65535.";
  }
  if (!/^\d{6}$/.test(code.replace(/\s/g, ""))) {
    return "Enter the 6-digit pairing code shown on the other device.";
  }
  return null;
}
