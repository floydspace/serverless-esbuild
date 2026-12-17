declare module 'bestzip' {
  export type BestZipOptions = {
    source: string;
    destination: string;
    cwd: string;
  };

  export default function bestzip(options: BestZipOptions): Promise<void>;
}
