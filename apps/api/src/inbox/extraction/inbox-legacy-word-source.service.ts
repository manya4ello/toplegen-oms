import { Injectable } from '@nestjs/common';
import { RemoteLegacyWordParser } from '../../common/legacy-word-worker.client';
import { LegacyWordError, type LegacyWordFailureCode } from '../../common/legacy-word-native';
import type { NativeTextSegment, SupplierNativeParseOptions } from '../../procurement/supplier-document-extraction.service';

export const INBOX_LEGACY_WORD_METHOD = 'inbox-legacy-word-native-v1';
export type InboxLegacyWordNativeResult = {
  method: typeof INBOX_LEGACY_WORD_METHOD;
  version: '1';
  nativeCoverage: 'unknown';
  coverageReasons: [];
} & ({
  status: 'succeeded';
  text: string;
  segments: NativeTextSegment[];
} | {
  status: 'needs_manual';
  failureCode: LegacyWordFailureCode;
});

@Injectable()
export class InboxLegacyWordSourceService {
  constructor(private readonly parser: RemoteLegacyWordParser) {}

  /** Byte-only worker adapter: no CFB parsing or converted-text persistence. */
  async extractNative(
    fileName: string,
    mimeType: string,
    bytes: Buffer,
    options: SupplierNativeParseOptions = {},
  ): Promise<InboxLegacyWordNativeResult> {
    const identity = { method: INBOX_LEGACY_WORD_METHOD, version: '1',
      nativeCoverage: 'unknown', coverageReasons: [] as [] } as const;
    try {
      if (!/\.doc$/i.test(fileName) || mimeType !== 'application/msword')
        throw new LegacyWordError('WORD_UNSUPPORTED');
      const result = await this.parser.getText(bytes, options);
      return { ...identity, status: 'succeeded', text: result.text, segments: result.segments };
    } catch (error) {
      return { ...identity, status: 'needs_manual',
        failureCode: error instanceof LegacyWordError ? error.code : 'WORD_SANDBOX_UNAVAILABLE' };
    }
  }
}
