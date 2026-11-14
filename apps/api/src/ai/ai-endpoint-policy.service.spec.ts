import { BadRequestException } from '@nestjs/common';
import { AiEndpointPolicyService, classifyAiEndpointAddress } from './ai-endpoint-policy.service';

describe('AiEndpointPolicyService', () => {
  const service = new AiEndpointPolicyService();

  it.each([
    ['169.254.169.254', 'metadata'],
    ['100.100.100.200', 'metadata'],
    ['127.0.0.1', 'loopback'],
    ['10.1.2.3', 'private'],
    ['192.168.10.2', 'private'],
    ['8.8.8.8', 'public'],
    ['::1', 'loopback'],
    ['fe80::1', 'link_local'],
    ['fd00::1', 'private'],
  ])('classifies %s as %s', (address, expected) => {
    expect(classifyAiEndpointAddress(address)).toBe(expected);
  });

  it.each([
    'http://169.254.169.254/latest/meta-data',
    'http://100.100.100.200/latest/meta-data',
    'http://metadata.google.internal/computeMetadata/v1',
    'http://[fe80::1]/v1',
  ])('always blocks metadata and link-local targets: %s', async (url) => {
    await expect(service.assertAllowed(url, 'allow_private')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('blocks private endpoints under the default public-only policy', async () => {
    await expect(service.assertAllowed('http://127.0.0.1:11434/v1', 'public_only')).rejects.toThrow(
      'public network address',
    );
  });

  it('allows an explicit local-model policy but still strips no security constraints', async () => {
    const url = await service.assertAllowed('http://127.0.0.1:11434/v1/', 'allow_private');
    expect(url.toString()).toBe('http://127.0.0.1:11434/v1');
  });

  it('rejects credentials and query strings embedded in an endpoint URL', async () => {
    await expect(service.assertAllowed('https://user:secret@8.8.8.8/v1?token=leak', 'public_only')).rejects.toThrow(
      'must not contain credentials',
    );
  });
});
