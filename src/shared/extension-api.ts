export type ExtensionApi = typeof chrome;

function resolve(): ExtensionApi {
  return ((globalThis as any).browser ?? (globalThis as any).chrome) as ExtensionApi;
}

export const ext: ExtensionApi = new Proxy({} as ExtensionApi, {
  get(_target, prop) {
    const api = resolve();
    const value = (api as any)?.[prop];
    return typeof value === 'function' ? value.bind(api) : value;
  },
}) as ExtensionApi;

export default ext;

export function extensionOrigin(): string {
  try {
    const api = resolve();
    return new URL(api.runtime.getURL('/')).origin;
  } catch {
    // Fallback for non-extension contexts (tests).
    const api = resolve();
    const id = (api as any)?.runtime?.id ?? '';
    return id ? `chrome-extension://${id}` : '';
  }
}
