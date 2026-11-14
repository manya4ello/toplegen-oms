import { BadRequestException } from '@nestjs/common';
import { normalizeCreateProductInput, normalizeUpdateProductInput } from './products.input';

const minimal = { defaultName: ' Test ', baseUom: ' PCS ', isActive: true };

describe('normalizeUpdateProductInput', () => {
  it('preserves explicit false without adding omitted fields', () => {
    expect(normalizeUpdateProductInput({ isActive: false })).toEqual({ isActive: false });
  });

  it('normalizes only canonical fields, with nullable description clearing', () => {
    expect(normalizeUpdateProductInput({ internalCode: ' sku ', defaultName: ' Name ',
      baseUom: ' PCS ', brand: ' Brand ', manufacturer: '', category: ' Tools ',
      description: null, tracksSerial: false, tracksBatch: true,
    })).toEqual({ internalCode: 'SKU', defaultName: 'Name', baseUom: 'pcs',
      brand: 'Brand', manufacturer: '', category: 'Tools', description: '',
      tracksSerial: false, tracksBatch: true });
  });

  it.each([{}, { code: 'unknown', name: 'unknown', uom: 'unknown', arbitrary: true }])
  ('ignores unknown fields without constructing any changes: %j', (body) => {
    expect(normalizeUpdateProductInput(body)).toEqual({});
  });

  it.each([null, [], 'text', 1, false])('rejects a non-object patch: %j', (body) => {
    expect(() => normalizeUpdateProductInput(body)).toThrow(BadRequestException);
  });

  it.each(['internalCode', 'defaultName', 'baseUom', 'brand', 'manufacturer', 'category', 'description'])
  ('rejects invalid supplied text %s', (field) => {
    for (const value of [undefined, 42, false, [], {}]) {
      expect(() => normalizeUpdateProductInput({ [field]: value })).toThrow(`${field} must be a string`);
    }
    if (field !== 'description') {
      expect(() => normalizeUpdateProductInput({ [field]: null })).toThrow(`${field} must be a string`);
    }
  });

  it.each(['defaultName', 'baseUom'])('rejects blank required text %s', (field) => {
    expect(() => normalizeUpdateProductInput({ [field]: ' ' })).toThrow(`${field} must not be blank`);
  });

  it.each(['isActive', 'tracksSerial', 'tracksBatch'])('rejects invalid supplied boolean %s', (field) => {
    for (const value of [undefined, null, 'false', 0, {}, []]) {
      expect(() => normalizeUpdateProductInput({ [field]: value })).toThrow(`${field} must be a boolean`);
    }
  });
});

describe('normalizeCreateProductInput', () => {
  it('normalizes canonical and short fields to identical create data', () => {
    expect(normalizeCreateProductInput({ ...minimal, internalCode: ' sku ' })).toEqual(
      normalizeCreateProductInput({ code: ' sku ', name: ' Test ', uom: ' PCS ', isActive: true }),
    );
  });

  it('accepts equivalent normalized alias pairs', () => {
    expect(normalizeCreateProductInput({ ...minimal, name: 'Test', uom: 'pcs', internalCode: 'sku', code: ' SKU ' }))
      .toMatchObject({ internalCode: 'SKU', defaultName: 'Test', baseUom: 'pcs' });
  });

  it('preserves existing full metadata and tracking settings', () => {
    expect(normalizeCreateProductInput({ ...minimal, internalCode: '', brand: ' Brand ',
      manufacturer: ' Maker ', category: ' Category ', description: ' Text ',
      manufacturerPartNumber: ' MPN ', tracksSerial: true, tracksBatch: true,
    })).toEqual({ internalCode: '', defaultName: 'Test', baseUom: 'pcs', isActive: true,
      brand: 'Brand', manufacturer: 'Maker', category: 'Category', description: 'Text',
      manufacturerPartNumber: ' MPN ', tracksSerial: true, tracksBatch: true });
  });

  it('defaults omitted or null metadata and optional code/tracking', () => {
    expect(normalizeCreateProductInput({ ...minimal, brand: null, manufacturer: null,
      category: null, description: null, manufacturerPartNumber: null,
    })).toMatchObject({ internalCode: '', brand: '', manufacturer: '', category: '',
      description: '', manufacturerPartNumber: null, tracksSerial: false, tracksBatch: false });
  });

  it.each([null, [], 'text', true, 123])('rejects non-object body: %j', (body) => {
    expect(() => normalizeCreateProductInput(body)).toThrow(BadRequestException);
  });

  it.each(['internalCode', 'code', 'defaultName', 'name', 'baseUom', 'uom',
    'brand', 'manufacturer', 'category', 'description', 'manufacturerPartNumber'])
  ('rejects invalid string field %s', (field) => {
    for (const value of [42, {}, [], false]) {
      expect(() => normalizeCreateProductInput({ ...minimal, [field]: value })).toThrow(`${field} must be a string`);
    }
  });

  it.each(['internalCode', 'code', 'defaultName', 'name', 'baseUom', 'uom'])
  ('rejects null canonical/alias string %s', (field) => {
    expect(() => normalizeCreateProductInput({ ...minimal, [field]: null })).toThrow(`${field} must be a string`);
  });

  it.each(['isActive', 'tracksSerial', 'tracksBatch'])('requires boolean %s', (field) => {
    for (const value of ['true', 1, null, {}]) {
      expect(() => normalizeCreateProductInput({ ...minimal, [field]: value })).toThrow(`${field} must be a boolean`);
    }
  });

  it('requires explicit isActive', () => {
    expect(() => normalizeCreateProductInput({ name: 'Name', uom: 'pcs' })).toThrow('isActive must be a boolean');
  });

  it.each([
    { ...minimal, defaultName: undefined }, { ...minimal, defaultName: ' ' },
    { ...minimal, baseUom: undefined }, { ...minimal, baseUom: ' ' },
    { name: ' ', uom: 'pcs', isActive: true }, { name: 'Name', uom: ' ', isActive: true },
  ])('requires non-blank name and UOM: %j', (body) => {
    expect(() => normalizeCreateProductInput(body)).toThrow(BadRequestException);
  });

  it.each([
    ['internalCode', { ...minimal, internalCode: 'A', code: 'B' }],
    ['defaultName', { ...minimal, name: 'Other' }],
    ['baseUom', { ...minimal, uom: 'kg' }],
  ])('rejects conflicting pair %s', (field, body) => {
    expect(() => normalizeCreateProductInput(body)).toThrow(`${field} conflicts`);
  });
});
