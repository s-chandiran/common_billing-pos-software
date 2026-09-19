import { describe, expect, it } from 'vitest';
import { buildNameLikePattern } from './infrastructure/database/repositories/catalog.repository.js';

describe('buildNameLikePattern', () => {
  it('anchors a plain term to the start of the name by default', () => {
    expect(buildNameLikePattern('amlo')).toBe('amlo%');
    expect(buildNameLikePattern('amlo', 'PREFIX')).toBe('amlo%');
  });

  it('wraps a contains term on both sides', () => {
    expect(buildNameLikePattern('ba', 'CONTAINS')).toBe('%ba%');
  });

  it('escapes % so it is searched literally instead of matching everything', () => {
    expect(buildNameLikePattern('%')).toBe('\\%%');
    expect(buildNameLikePattern('%', 'CONTAINS')).toBe('%\\%%');
    expect(buildNameLikePattern('50%')).toBe('50\\%%');
  });

  it('escapes _ so it is not a single-character wildcard', () => {
    expect(buildNameLikePattern('a_b')).toBe('a\\_b%');
    expect(buildNameLikePattern('_', 'CONTAINS')).toBe('%\\_%');
  });

  it('escapes the escape character itself', () => {
    expect(buildNameLikePattern('a\\b')).toBe('a\\\\b%');
    expect(buildNameLikePattern('\\', 'CONTAINS')).toBe('%\\\\%');
  });

  it('leaves ordinary punctuation and spaces alone', () => {
    expect(buildNameLikePattern('Amlodipine 5 mg (GA)-', 'CONTAINS')).toBe(
      '%Amlodipine 5 mg (GA)-%',
    );
  });
});
