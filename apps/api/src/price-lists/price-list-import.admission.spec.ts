import { BadRequestException } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { deflateRawSync } from 'node:zlib';
import {
  access,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  admitPriceListFile,
  admitPriceListMapping,
  admitPriceListMetadata,
  parsePriceListMappingJson,
} from './price-list-import.admission';
import {
  cleanupPriceListImportArtifact,
  readPriceListImportArtifact,
} from './price-list-import.storage';

const mapping = {
  supplierCode: 'A',
  productName: 'B',
  unitPrice: 'C',
  currencyCode: 'USD',
  moq: null,
  leadTimeDays: null,
  effectiveFromCol: null,
  effectiveUntilCol: null,
  headerRow: 1,
  dataStartRow: 2,
};

function filenameCrc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function compressedWorkbook(
  xml: string,
  declaredSize?: number,
  storedExtra?: [string, string],
  unicodePath?: {
    raw: string;
    effective: string;
    version?: number;
    staleCrc?: boolean;
    utf8Flag?: boolean;
  },
): Buffer {
  const names = [
    '[Content_Types].xml',
    'xl/workbook.xml',
    'xl/worksheets/sheet1.xml',
  ];
  const contents = ['<Types/>', '<workbook/>', xml];
  let storedIndex = -1;
  if (storedExtra) {
    storedIndex = names.indexOf(storedExtra[0]);
    if (storedIndex < 0) {
      storedIndex = names.length;
      names.push(storedExtra[0]);
      contents.push(storedExtra[1]);
    } else contents[storedIndex] = storedExtra[1];
  }
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  names.forEach((name, index) => {
    const nameBytes = Buffer.from(name);
    const override = unicodePath?.raw === name ? unicodePath : undefined;
    let extra = Buffer.alloc(0);
    if (override) {
      const unicodeName = Buffer.from(override.effective);
      extra = Buffer.alloc(9 + unicodeName.length);
      extra.writeUInt16LE(0x7075);
      extra.writeUInt16LE(5 + unicodeName.length, 2);
      extra[4] = override.version ?? 1;
      extra.writeUInt32LE(
        (filenameCrc32(nameBytes) + (override.staleCrc ? 1 : 0)) >>> 0,
        5,
      );
      unicodeName.copy(extra, 9);
    }
    const bytes = Buffer.from(contents[index]);
    const method = index === storedIndex ? 0 : 8;
    const compressed = method === 0 ? bytes : deflateRawSync(bytes);
    const size =
      index === 2 && declaredSize !== undefined ? declaredSize : bytes.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    if (override?.utf8Flag) local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    localParts.push(local, nameBytes, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 6);
    if (override?.utf8Flag) central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes, extra);
    offset += local.length + nameBytes.length + compressed.length;
  });
  const central = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, central, end]);
}

describe('price-list upload admission: workbook and CSV budgets, hostile structures, storage fences', () => {
  it('rejects sparse worksheet coordinates hidden by a ZIP Unicode Path override', async () => {
    const load = jest.spyOn(
      Object.getPrototypeOf(new ExcelJS.Workbook().xlsx),
      'load',
    );
    try {
      const buffer = compressedWorkbook(
        '<worksheet><sheetData/></worksheet>',
        undefined,
        [
          'custom/blob.bin',
          '<worksheet><sheetData><row r="100001"/></sheetData></worksheet>',
        ],
        { raw: 'custom/blob.bin', effective: 'xl/worksheets/sheet2.xml' },
      );
      // The direct helper must classify JSZip's effective name. Never hand
      // this sparse graph to native; a load call is independently fenced.
      await expect(
        admitPriceListFile(buffer, 'catalog.xlsx'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(load).not.toHaveBeenCalled();
    } finally {
      load.mockRestore();
    }
  });
  it('rejects duplicate effective ZIP names introduced by Unicode Path metadata', async () => {
    const buffer = compressedWorkbook(
      '<worksheet><sheetData/></worksheet>',
      undefined,
      ['custom/blob.bin', '<workbook/>'],
      { raw: 'custom/blob.bin', effective: 'xl/workbook.xml' },
    );
    await expect(
      admitPriceListFile(buffer, 'catalog.xlsx'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
  it('preserves a benign Unicode Path filename in an ignored custom part', async () => {
    const buffer = compressedWorkbook(
      '<worksheet><sheetData/></worksheet>',
      undefined,
      ['custom/blob.bin', '<custom/>'],
      { raw: 'custom/blob.bin', effective: 'custom/données.xml' },
    );
    await expect(
      admitPriceListFile(buffer, 'catalog.xlsx'),
    ).resolves.toBeNull();
  });
  it('preserves a CRC-valid Unicode Path that retains the worksheet filename', async () => {
    const buffer = compressedWorkbook(
      '<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>',
      undefined,
      undefined,
      {
        raw: 'xl/worksheets/sheet1.xml',
        effective: 'xl/worksheets/sheet1.xml',
      },
    );
    await expect(
      admitPriceListFile(buffer, 'catalog.xlsx'),
    ).resolves.toBeNull();
  });
  it('preserves an ordinary Unicode filename without Unicode Path metadata', async () => {
    const buffer = compressedWorkbook(
      '<worksheet><sheetData/></worksheet>',
      undefined,
      ['custom/données.xml', '<custom/>'],
    );
    await expect(
      admitPriceListFile(buffer, 'catalog.xlsx'),
    ).resolves.toBeNull();
  });
  it.each([{ version: 2 }, { staleCrc: true }, { utf8Flag: true }])(
    'ignores a Unicode Path override ignored by native ZIP decoding: %j',
    async (ignored) => {
      const buffer = compressedWorkbook(
        '<worksheet><sheetData/></worksheet>',
        undefined,
        [
          'custom/blob.bin',
          '<worksheet><sheetData><row r="100001"/></sheetData></worksheet>',
        ],
        {
          raw: 'custom/blob.bin',
          effective: 'xl/worksheets/sheet2.xml',
          ...ignored,
        },
      );
      await expect(
        admitPriceListFile(buffer, 'catalog.xlsx'),
      ).resolves.toBeNull();
    },
  );
  it('rejects CSV mid-field quote overflow before constructing the native parser', async () => {
    const csv =
      jest.requireActual<typeof import('@fast-csv/parse')>('@fast-csv/parse');
    const construct = jest.spyOn(csv, 'parseString').mockImplementation(() => {
      throw new BadRequestException('CSV construction sentinel');
    });
    try {
      const input = 'code,name,price\nx",' + 'value,'.repeat(16_384);
      await expect(
        admitPriceListFile(Buffer.from(input), 'catalog.csv'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(construct).not.toHaveBeenCalled();
    } finally {
      construct.mockRestore();
    }
  });
  it.each([',', ';', '\t'])(
    'preserves legitimate unquoted mid-field quote text with delimiter %j',
    async (delimiter) => {
      const input =
        ['code', 'name', 'price'].join(delimiter) +
        '\n' +
        ['x"', 'Tool', '12.50'].join(delimiter) +
        '\n';
      await expect(
        admitPriceListFile(Buffer.from(input), 'catalog.csv'),
      ).resolves.toEqual([
        ['code', 'name', 'price'],
        ['x"', 'Tool', '12.50'],
      ]);
    },
  );
  it.each([',', ';', '\t'])(
    'detects the delimiter when the first record contains an unquoted mid-field quote: %j',
    async (delimiter) => {
      const input =
        ['x"', 'name', 'price'].join(delimiter) +
        '\n' +
        ['A', 'Tool', '12.50'].join(delimiter) +
        '\n';
      await expect(
        admitPriceListFile(Buffer.from(input), 'catalog.csv'),
      ).resolves.toEqual([
        ['x"', 'name', 'price'],
        ['A', 'Tool', '12.50'],
      ]);
    },
  );
  it.each([
    "'Prices'!$A$1:$A$100001",
    "'Prices'!$A$1:$XFD$100000",
    "'Prices'!$A$9007199254740992:$A$9007199254740993",
    "'Prices'!$A$1:$A$&#49;00001",
    "'Prices'!$A$1:$&#x58;FD$100000",
  ])(
    'rejects unsafe defined-name native range expansion: %s',
    async (range) => {
      // Do not hand these ranges to native DefinedNames/CellMatrix: their loops
      // allocate rectangles and unsafe row increments can fail to advance.
      const xml = `<workbook><definedNames><definedName name="Unsafe">${range}</definedName></definedNames></workbook>`;
      await expect(
        admitPriceListFile(
          compressedWorkbook('<worksheet><sheetData/></worksheet>', undefined, [
            'xl/workbook.xml',
            xml,
          ]),
          'catalog.xlsx',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );
  it('preserves genuine named ranges, print area, and row/column print titles', async () => {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Prices');
    worksheet.addRow(['code', 'name', 'price']);
    worksheet.addRow(['A', 'Tool', 12.5]);
    workbook.definedNames.add('Prices!$A$2:$C$2', 'Line');
    worksheet.pageSetup.printArea = 'A1:C2';
    worksheet.pageSetup.printTitlesRow = '1:1';
    worksheet.pageSetup.printTitlesColumn = 'A:A';
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    await expect(
      admitPriceListFile(buffer, 'catalog.xlsx'),
    ).resolves.toBeNull();
    const loaded = new ExcelJS.Workbook();
    await loaded.xlsx.load(buffer as never);
    expect(loaded.definedNames.getNames('Prices!A2')).toContain('Line');
    expect(loaded.worksheets[0].pageSetup).toMatchObject({
      printArea: 'A1:C2',
      printTitlesRow: '1:1',
      printTitlesColumn: 'A:A',
    });
  });
  it('accepts bounded numeric-entity defined-name coordinates', async () => {
    const xml =
      '<workbook><definedNames><definedName name="Safe">&apos;Prices&apos;!$&#65;$&#50;:$C$2</definedName></definedNames></workbook>';
    await expect(
      admitPriceListFile(
        compressedWorkbook('<worksheet><sheetData/></worksheet>', undefined, [
          'xl/workbook.xml',
          xml,
        ]),
        'catalog.xlsx',
      ),
    ).resolves.toBeNull();
  });
  it('keeps quoted sheet commas/apostrophes and native-accepted range text variants', async () => {
    const ranges =
      "'Prices, O''Brien'!$A$2:$C$2,'Prices, O''Brien'!prefix$A$2suffix:$C$2suffix";
    const xml = `<workbook><definedNames><definedName name="Line">${ranges}</definedName></definedNames></workbook>`;
    await expect(
      admitPriceListFile(
        compressedWorkbook('<worksheet><sheetData/></worksheet>', undefined, [
          'xl/workbook.xml',
          xml,
        ]),
        'catalog.xlsx',
      ),
    ).resolves.toBeNull();
  });
  it.each([
    "'Prices, O''Brien'!prefix$A$1suffix:$A$100001suffix",
    "'Prices'!$XFD$100000:$A$1",
  ])('rejects native-expanded named-range text variants: %s', async (range) => {
    const xml = `<workbook><definedNames><definedName name="Unsafe">${range}</definedName></definedNames></workbook>`;
    await expect(
      admitPriceListFile(
        compressedWorkbook('<worksheet><sheetData/></worksheet>', undefined, [
          'xl/workbook.xml',
          xml,
        ]),
        'catalog.xlsx',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
  it('accepts a small reversed named rectangle through native loading', async () => {
    // Keep the reversed coordinates in XML: a writer-created name would
    // already be normalized before admission sees it. Native expands six cells.
    const xml =
      '<workbook><sheets/><definedNames><definedName name="Reversed">Prices!$C$3:$A$2</definedName></definedNames></workbook>';
    const buffer = compressedWorkbook(
      '<worksheet><sheetData/></worksheet>',
      undefined,
      ['xl/workbook.xml', xml],
    );
    await expect(
      admitPriceListFile(buffer, 'catalog.xlsx'),
    ).resolves.toBeNull();
    const loaded = new ExcelJS.Workbook();
    await loaded.xlsx.load(buffer as never);
    expect(loaded.definedNames.getNames('Prices!A2')).toContain('Reversed');
    expect(loaded.definedNames.getNames('Prices!C3')).toContain('Reversed');
    expect(loaded.definedNames.getNames('Prices!A1')).not.toContain('Reversed');
  });
  it.each([
    "<!-- </definedName> -->'Prices'!$A$1:$A$100001",
    "'Prices'!$A$1:<![CDATA[</definedName>]]>$A$100001",
  ])(
    'rejects unsafe defined names despite inert XML closing-tag text: %s',
    async (range) => {
      // Admission only: native parse-sax ignores both comments and CDATA.
      // Neither token closes the native definedName. Never invoke its loop.
      const xml = `<workbook><definedNames><definedName name="Unsafe">${range}</definedName></definedNames></workbook>`;
      await expect(
        admitPriceListFile(
          compressedWorkbook('<worksheet><sheetData/></worksheet>', undefined, [
            'xl/workbook.xml',
            xml,
          ]),
          'catalog.xlsx',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );
  it('ignores commented range markers and CDATA range text like native SAX', async () => {
    const xml =
      '<workbook><sheets/><definedNames><definedName name="Safe"><!-- </definedName> Prices!$A$1:$A$100001 --><![CDATA[Prices!$A$1:$XFD$100000]]>Prices!$A$2<?note inert?>:$C$2</definedName></definedNames></workbook>';
    const buffer = compressedWorkbook(
      '<worksheet><sheetData/></worksheet>',
      undefined,
      ['xl/workbook.xml', xml],
    );
    await expect(
      admitPriceListFile(buffer, 'catalog.xlsx'),
    ).resolves.toBeNull();
    const loaded = new ExcelJS.Workbook();
    await loaded.xlsx.load(buffer as never);
    expect(loaded.definedNames.getNames('Prices!A2')).toContain('Safe');
    expect(loaded.definedNames.getNames('Prices!A3')).not.toContain('Safe');
  });
  it.each(['<child/>', '<child></child>'])(
    'rejects real child markup inside a text-only defined name: %s',
    async (child) => {
      // Native closes its range parser at the first real child close event.
      // OOXML definedName is text-only. Admission must refuse this structure,
      // rather than concatenate a suffix that hides the native range marker.
      const xml = `<workbook><definedNames><definedName name="Unsafe">Prices!$A$1:$A$100001${child}ignored!</definedName></definedNames></workbook>`;
      await expect(
        admitPriceListFile(
          compressedWorkbook('<worksheet><sheetData/></worksheet>', undefined, [
            'xl/workbook.xml',
            xml,
          ]),
          'catalog.xlsx',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );
  it('retains native-ignored bare-range, constants, and print-name semantics', async () => {
    const xml =
      '<workbook><definedNames><definedName name="Bare">Prices!A1:XFD1048576</definedName><definedName name="Constant">3.14</definedName><definedName name="_xlnm.Print_Titles" localSheetId="0">Prices!$1:$1048576,Prices!$A:$XFD</definedName><definedName name="_xlnm.Print_Area" localSheetId="0">Prices!$A$1:$XFD$1048576</definedName></definedNames></workbook>';
    await expect(
      admitPriceListFile(
        compressedWorkbook('<worksheet><sheetData/></worksheet>', undefined, [
          'xl/workbook.xml',
          xml,
        ]),
        'catalog.xlsx',
      ),
    ).resolves.toBeNull();
  });
  it.each([
    ['shared strings', 'xl/sharedStrings.xml', '<sst>', '<si/>', '</sst>'],
    [
      'rich text runs',
      'xl/sharedStrings.xml',
      '<sst><si>',
      '<r/>',
      '</si></sst>',
    ],
    [
      'style entries',
      'xl/styles.xml',
      '<styleSheet><fonts>',
      '<font/>',
      '</fonts></styleSheet>',
    ],
  ])(
    'rejects unreferenced native %s allocations before loading',
    async (_kind, name, start, item, end) => {
      // Native is never called. Actual XML counters are driven past the frozen
      // one-million budget by a 4-7 MiB stored entry, ratio exactly 1, not forged
      // sizes or a giant ExcelJS model. Only the bounded admission scanner runs.
      const xml = start + item.repeat(1_000_001) + end;
      const buffer = compressedWorkbook(
        '<worksheet><sheetData/></worksheet>',
        undefined,
        [name, xml],
      );
      expect(buffer.length).toBeLessThan(10 * 1024 * 1024);
      await expect(
        admitPriceListFile(buffer, 'catalog.xlsx'),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
    30_000,
  );
  it('ignores native string/style allocation tags inside XML comments and CDATA', async () => {
    const xml =
      '<sst><!--' +
      '<si/>'.repeat(500_001) +
      '--><![CDATA[' +
      '<r/>'.repeat(500_001) +
      ']]><si><t>Tool</t></si></sst>';
    await expect(
      admitPriceListFile(
        compressedWorkbook('<worksheet><sheetData/></worksheet>', undefined, [
          'xl/sharedStrings.xml',
          xml,
        ]),
        'catalog.xlsx',
      ),
    ).resolves.toBeNull();
  }, 30_000);
  it('rejects sparse coordinates in a loader-recognized worksheet path alias', async () => {
    // ExcelJS uses an unanchored worksheet path match, including this prefix.
    const buffer = compressedWorkbook(
      '<worksheet><sheetData/></worksheet>',
      undefined,
      [
        'custom/xl/worksheets/sheet2.xml',
        '<worksheet><sheetData><row r="100001"/></sheetData></worksheet>',
      ],
    );
    await expect(
      admitPriceListFile(buffer, 'catalog.xlsx'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
  it('does not apply the auxiliary model budget to ignored custom XML parts', async () => {
    const custom = '<custom>' + '<entry/>'.repeat(1_000_001) + '</custom>';
    await expect(
      admitPriceListFile(
        compressedWorkbook('<worksheet><sheetData/></worksheet>', undefined, [
          'custom/data.xml',
          custom,
        ]),
        'catalog.xlsx',
      ),
    ).resolves.toBeNull();
  }, 30_000);
  it.each([-Infinity, Infinity, NaN, 100_001, '2'])(
    'rejects unsafe service row controls %s',
    (row) => {
      expect(() =>
        admitPriceListMapping({ ...mapping, dataStartRow: row }),
      ).toThrow(BadRequestException);
    },
  );
  it.each(['USD', 'EUR', 'ILS', 'A', 'AB', null])(
    'preserves currency mapping %s',
    (currency) => {
      const value = {
        ...mapping,
        supplierCode: '1',
        unitPrice: '16384',
        productName: 'XFD',
        currencyCode: currency,
      };
      expect(admitPriceListMapping(value)).toBe(value);
    },
  );
  it.each(['', 'application/octet-stream', 'application/csv'])(
    'accepts existing CSV MIME %s',
    (mimetype) => {
      expect(() =>
        admitPriceListMetadata({ originalname: 'Prices.CSV', mimetype }),
      ).not.toThrow();
    },
  );
  it.each([
    ['rows', 'x\n'.repeat(100_001)],
    ['rows, the last record unterminated', 'x\n'.repeat(100_000) + 'x'],
    ['columns', Array.from({ length: 16_385 }, () => 'x').join(',')],
    [
      'fields',
      (Array.from({ length: 1_000 }, () => 'x').join(',') + '\n').repeat(1_001),
    ],
  ])(
    'rejects CSV above the %s budget before any parser allocates for it',
    async (_budget, input) => {
      const csv =
        jest.requireActual<typeof import('@fast-csv/parse')>('@fast-csv/parse');
      const construct = jest.spyOn(csv, 'parseString');
      try {
        await expect(
          admitPriceListFile(Buffer.from(input), 'catalog.csv'),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(construct).not.toHaveBeenCalled();
      } finally {
        construct.mockRestore();
      }
    },
  );
  it('counts a CRLF as one record break and escaped quotes as data, not as the end of a quoted field', async () => {
    await expect(
      admitPriceListFile(Buffer.from('x\r\n'.repeat(60_000)), 'catalog.csv'),
    ).resolves.toHaveLength(60_000);
    const quoted = '"say ""hi""' + ','.repeat(16_400) + '"';
    const records = await admitPriceListFile(
      Buffer.from(quoted),
      'catalog.csv',
    );
    expect(records).toHaveLength(1);
    expect(records![0]).toHaveLength(1);
  });
  it('prefers the comma when two delimiters tie in the first record', async () => {
    await expect(
      admitPriceListFile(Buffer.from('a,b;c\n1,2;3\n'), 'catalog.csv'),
    ).resolves.toEqual([
      ['a', 'b;c'],
      ['1', '2;3'],
    ]);
  });
  it('preserves BOM, delimiters, escaped quotes, multiline fields, and trailing CRLF', async () => {
    await expect(
      admitPriceListFile(
        Buffer.from(
          '\uFEFFcode;name;price\r\nA;"Tool; ""quoted""\nnext";12.50\r\n',
        ),
        'catalog.csv',
      ),
    ).resolves.toEqual([
      ['code', 'name', 'price'],
      ['A', 'Tool; "quoted"\nnext', '12.50'],
    ]);
  });
  it('rejects actual ZIP expansion with forged low metadata before native loading', async () => {
    const load = jest.spyOn(
      Object.getPrototypeOf(new ExcelJS.Workbook().xlsx),
      'load',
    );
    try {
      await expect(
        admitPriceListFile(
          compressedWorkbook(
            '<worksheet><sheetData/>' + ' '.repeat(100_000) + '</worksheet>',
            1,
          ),
          'catalog.xlsx',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(load).not.toHaveBeenCalled();
    } finally {
      load.mockRestore();
    }
  });
  it('rejects genuine expansion ratios over 100', async () => {
    await expect(
      admitPriceListFile(
        compressedWorkbook(
          '<worksheet>' + ' '.repeat(100_000) + '</worksheet>',
        ),
        'catalog.xlsx',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
  it.each(['entry count', 'total expanded bytes'])(
    'rejects advertised ZIP %s over its budget',
    async (budget) => {
      const buffer = compressedWorkbook('<worksheet><sheetData/></worksheet>');
      if (budget === 'entry count') {
        buffer.writeUInt16LE(2_001, buffer.length - 22 + 8);
        buffer.writeUInt16LE(2_001, buffer.length - 22 + 10);
      } else {
        for (let offset = 0; offset <= buffer.length - 46; offset += 1) {
          if (buffer.readUInt32LE(offset) === 0x02014b50) {
            buffer.writeUInt32LE(100 * 1024 * 1024 + 1, offset + 24);
            break;
          }
        }
      }
      await expect(
        admitPriceListFile(buffer, 'catalog.xlsx'),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );
  it.each([
    '<worksheet><sheetData><row r="&#x31;00001"/></sheetData></worksheet>',
    '<worksheet><sheetData><row r="1"><c r="XFE1"/></row></sheetData></worksheet>',
    '<worksheet><cols><col min="1" max="16385"/></cols></worksheet>',
    '<worksheet><mergeCells><mergeCell ref="A1:XFD100000"/></mergeCells></worksheet>',
  ])('rejects sparse XML graph coordinates: %s', async (xml) => {
    await expect(
      admitPriceListFile(compressedWorkbook(xml), 'catalog.xlsx'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
  it.each(['catalog.xlsx', 'catalog.xls'])(
    'rejects CFB legacy bytes for %s without pretending native XLS support',
    async (name) => {
      const bytes = Buffer.concat([
        Buffer.from('d0cf11e0a1b11ae1', 'hex'),
        Buffer.alloc(512),
      ]);
      await expect(admitPriceListFile(bytes, name)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    },
  );
  it.each(['catalog.csv', 'catalog.xlsx'])(
    'rejects renamed binary input for %s',
    async (name) => {
      await expect(
        admitPriceListFile(Buffer.from('%PDF-1.7\n'), name),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );
  it('refuses outside-root read/cleanup and caps actual staged bytes despite declared metadata', async () => {
    const root = await mkdtemp(join(tmpdir(), 'price-list-storage-fence-'));
    const previousUploadsDir = process.env.UPLOADS_DIR;
    process.env.UPLOADS_DIR = root;
    const directory = join(root, 'price-list-imports');
    const outside = join(root, 'other-data.bin');
    const oversized = join(directory, 'owned.upload');
    await mkdir(directory);
    await writeFile(outside, 'preserve customer data');
    await writeFile(oversized, Buffer.alloc(10 * 1024 * 1024 + 1));
    try {
      await expect(readPriceListImportArtifact(outside)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(
        cleanupPriceListImportArtifact({ path: outside }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(access(outside)).resolves.toBeUndefined();
      await expect(
        readPriceListImportArtifact(oversized),
      ).rejects.toBeInstanceOf(BadRequestException);
      await cleanupPriceListImportArtifact({ path: oversized });
      await expect(access(oversized)).rejects.toThrow();
    } finally {
      if (previousUploadsDir === undefined) delete process.env.UPLOADS_DIR;
      else process.env.UPLOADS_DIR = previousUploadsDir;
      await rm(root, { recursive: true, force: true });
    }
  });
  it('refuses escaped intermediate directory links without deleting their target', async () => {
    const root = await mkdtemp(join(tmpdir(), 'price-list-link-fence-'));
    const previousUploadsDir = process.env.UPLOADS_DIR;
    process.env.UPLOADS_DIR = root;
    const directory = join(root, 'price-list-imports');
    const outside = join(root, 'customer-files');
    await mkdir(directory);
    await mkdir(outside);
    await writeFile(join(outside, 'other.upload'), 'preserve customer data');
    await symlink(outside, join(directory, 'link'), 'junction');
    const linked = join(directory, 'link', 'other.upload');
    try {
      await expect(readPriceListImportArtifact(linked)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(
        cleanupPriceListImportArtifact({ path: linked }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        access(join(outside, 'other.upload')),
      ).resolves.toBeUndefined();
    } finally {
      if (previousUploadsDir === undefined) delete process.env.UPLOADS_DIR;
      else process.env.UPLOADS_DIR = previousUploadsDir;
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('price-list import input rules', () => {
  describe('column mapping', () => {
    it.each([
      ['an unknown field', { ...mapping, injected: 'A' }],
      ['an array', []],
      ['null', null],
      ['a header row of zero', { ...mapping, headerRow: 0 }],
      ['a fractional header row', { ...mapping, headerRow: 1.5 }],
      ['a header row past 100000', { ...mapping, headerRow: 100_001 }],
      ['a missing data start row', { ...mapping, dataStartRow: undefined }],
      ['a numeric column', { ...mapping, unitPrice: 3 }],
      ['a column past XFD', { ...mapping, unitPrice: 'XFE' }],
      ['a column of zero', { ...mapping, productName: '0' }],
      ['a column past 16384', { ...mapping, moq: '16385' }],
      ['a column that is not a column', { ...mapping, leadTimeDays: 'A1' }],
      ['a four-letter currency', { ...mapping, currencyCode: 'USDX' }],
      ['a numeric currency', { ...mapping, currencyCode: 5 }],
    ])('refuses %s', (_name, value) => {
      expect(() => admitPriceListMapping(value)).toThrow(BadRequestException);
    });

    it('accepts optional columns left out or null', () => {
      const minimal = {
        supplierCode: 'A',
        productName: 'B',
        unitPrice: 'C',
        headerRow: 1,
        dataStartRow: 2,
      };
      expect(admitPriceListMapping(minimal)).toBe(minimal);
    });

    it.each([
      ['malformed JSON', '{'],
      ['text that is not a mapping', '[]'],
      ['a non-string body', undefined],
      [
        'more than 8192 characters',
        JSON.stringify(mapping) + ' '.repeat(8_200),
      ],
    ])('refuses %s as mapping JSON', (_name, text) => {
      expect(() => parsePriceListMappingJson(text)).toThrow(
        BadRequestException,
      );
    });

    it('parses valid mapping JSON', () => {
      expect(parsePriceListMappingJson(JSON.stringify(mapping))).toEqual(
        mapping,
      );
    });
  });

  describe('file type', () => {
    it.each([
      [
        'an .xlsx with the OOXML type',
        'Prices.XLSX',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ],
      ['an .xlsx sent as a zip', 'prices.xlsx', 'application/x-zip-compressed'],
      ['an .xls', 'prices.xls', 'application/vnd.ms-excel'],
      ['a .csv sent as plain text', 'prices.csv', 'text/plain'],
    ])('accepts %s', (_name, originalname, mimetype) => {
      expect(() =>
        admitPriceListMetadata({ originalname, mimetype }),
      ).not.toThrow();
    });

    it.each([
      ['an .exe', 'prices.exe', 'application/octet-stream'],
      ['a name without an extension', 'prices', 'text/csv'],
      ['an .xlsx with a CSV type', 'prices.xlsx', 'text/csv'],
      ['a .csv with a PDF type', 'prices.csv', 'application/pdf'],
      [
        'an .xls with the OOXML type',
        'prices.xls',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ],
      ['an .xls with a CSV type', 'prices.xls', 'text/csv'],
    ])('refuses %s', (_name, originalname, mimetype) => {
      expect(() => admitPriceListMetadata({ originalname, mimetype })).toThrow(
        BadRequestException,
      );
    });
  });

  describe('upload content', () => {
    it.each([
      ['an empty upload', Buffer.alloc(0), 'catalog.csv'],
      [
        'an upload over 10 MiB',
        Buffer.alloc(10 * 1024 * 1024 + 1, 0x61),
        'catalog.csv',
      ],
      [
        'a name that is neither csv nor spreadsheet',
        Buffer.from('a,b'),
        'catalog.txt',
      ],
      [
        'a CSV holding control characters',
        Buffer.from(`a,b${String.fromCharCode(1)}`),
        'catalog.csv',
      ],
    ])('refuses %s', async (_name, bytes, name) => {
      await expect(admitPriceListFile(bytes, name)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('refuses a real workbook under a name that is not a spreadsheet name', async () => {
      const workbook = compressedWorkbook(
        '<worksheet><sheetData/></worksheet>',
      );
      await expect(
        admitPriceListFile(workbook, 'catalog.pdf'),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        admitPriceListFile(workbook, 'catalog.xlsx'),
      ).resolves.toBeNull();
    });

    it('refuses a missing file name', async () => {
      await expect(
        admitPriceListFile(Buffer.from('a,b'), undefined as never),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('reads a semicolon-delimited CSV by the delimiter its first line uses', async () => {
      await expect(
        admitPriceListFile(
          Buffer.from(
            ['code;name;price', 'A;Tool;1,5'].join(String.fromCharCode(10)),
          ),
          'catalog.csv',
        ),
      ).resolves.toEqual([
        ['code', 'name', 'price'],
        ['A', 'Tool', '1,5'],
      ]);
    });
  });
});
