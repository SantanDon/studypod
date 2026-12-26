type ClientSource = { head: string; sourceFingerprint: string } | null;
type SplitModules = Record<string, { path: string; size: number }[]>;
export function captureClientSource(root: string): ClientSource;
export function recordClientBuild(dir: string, sameOrigin: boolean, root?: string, started?: ClientSource): Promise<void>;
export function verifyClientBuild(input: string, assets: string, modules?: SplitModules, root?: string): Promise<void>;
export function omitClientAsset(file: string): boolean;
export const clientReceipt: string;
