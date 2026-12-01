/* Types for csv-encoding.mjs, which is plain JavaScript on purpose: the release
   gate loads that exact module and tests its decision table, which it could not
   do with a .ts file. See the header of csv-encoding.mjs. */
export type CsvEncoding = 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'utf-16be' | 'windows-1252';

export interface DecodedCsv {
  text: string;
  encoding: CsvEncoding;
  /** What to show a person: "Windows-1252 (Western European)". */
  label: string;
  /** True only where the character set was inferred rather than read off a BOM. */
  guessed: boolean;
}

export declare const ENCODING_LABEL: Record<CsvEncoding, string>;
export declare function decodeCsvBytes(input: ArrayBuffer | Uint8Array): DecodedCsv;
export declare function readCsvFile(file: Blob): Promise<DecodedCsv>;
export declare function encodingNotice(result: DecodedCsv | null | undefined): string | null;
