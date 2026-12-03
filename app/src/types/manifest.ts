/** 데이터 manifest 타입. 앱은 manifest만 알고 나머지 파일 경로를 여기서 읽는다 (docs/data.md §1). */

export const SUPPORTED_SCHEMA_VERSION = 1;

export interface Manifest {
  schemaVersion: number;
  generatedAt: string;
  files: {
    products: string;
    chunks: string;
    vectors: string;
  };
  /** chunks.json 해시 (data/hash.ts) */
  chunksHash: string;
  counts: {
    products: number;
    chunks: number;
    vectors: number;
  };
}
