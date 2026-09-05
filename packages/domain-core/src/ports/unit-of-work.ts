/** Unit of work for transactional operations — implemented by the MySQL adapter. */
export interface UnitOfWork {
  beginImmediate(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

/** Repository port base — domain defines interfaces, infrastructure implements. */
export interface RepositoryPort {
  readonly name: string;
}

export * from '../errors/domain-error.js';
