declare module 'espeak-ng' {
  interface EspeakModul {
    FS: { readFile(pfad: string, wie: { encoding: 'utf8' }): string };
  }
  export default function espeak(wahl: {
    arguments: string[];
    print?: (zeile: string) => void;
    printErr?: (zeile: string) => void;
    instantiateWasm?: (
      importe: WebAssembly.Imports,
      fertig: (instanz: WebAssembly.Instance, modul: WebAssembly.Module) => void,
    ) => object;
  }): Promise<EspeakModul>;
}
