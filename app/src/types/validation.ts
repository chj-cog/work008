export type IssueSeverity = 'error' | 'warning';

export type IssueCode =
  | 'INVALID_TYPE'
  | 'MISSING_FIELD'
  | 'INVALID_VALUE'
  | 'DUPLICATE_ID'
  | 'DUPLICATE_MODEL_NAME'
  | 'PRODUCT_ID_MISMATCH'
  | 'INVALID_SUPPORT_STATUS'
  | 'INVALID_ENUM'
  | 'UNKNOWN_PRODUCT_REF'
  | 'MODEL_MISMATCH'
  | 'UNCONFIRMED_APPLICABILITY'
  | 'REUSE_NOT_ALLOWED'
  | 'SUPPORTED_WITHOUT_CHUNKS'
  | 'VECTOR_META_MISSING'
  | 'CHUNK_WITHOUT_VECTOR'
  | 'VECTOR_WITHOUT_CHUNK'
  | 'VECTOR_DIMENSION_MISMATCH'
  | 'VECTOR_INVALID_VALUE'
  | 'UNSUPPORTED_SCHEMA_VERSION'
  | 'MANIFEST_COUNT_MISMATCH'
  | 'HASH_MISMATCH'
  | 'INSECURE_URL'
  | 'SELF_REQUIRES'
  | 'SOURCE_SENTENCE_NOT_IN_TEXT'
  | 'UNKNOWN_UNIT'
  | 'UNKNOWN_REQUIRES_REF'
  | 'REQUIRES_PRODUCT_MISMATCH'
  // 임베딩 스크립트(파이프라인) 전용
  | 'OUTPUT_FORBIDDEN'
  | 'READ_FAILED'
  | 'EMBEDDING_FAILED'
  | 'WRITE_FAILED';

export interface ValidationIssue {
  severity: IssueSeverity;
  code: IssueCode;
  /** 예: `products[2].supportStatus` */
  path: string;
  message: string;
}

export interface ValidationResult {
  /** error가 하나도 없으면 true (warning은 허용) */
  ok: boolean;
  issues: ValidationIssue[];
}
