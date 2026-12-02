"""Workbook contract. From this directory, run with --regenerate to rebuild the asset."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from xml.etree import ElementTree as ET
from zipfile import ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
ASSET = ROOT / 'templates' / 'assignment-template.xlsx'
# The Shanghai branch and the batch authoring tool live on separate release lines.
WRITER = ('cabc5b3cec93c418ec84c1e05be9ee76ee6dba60:'
          'experiments/r24-cloud-sync/scripts/batch-xlsx.py')

ROWS = [
    ['题目', '参考话术', '评分要点', '型号', '品类', '平台'],
    ['示例电视 DEMO-TV 放上电视柜前要量哪些尺寸？',
     '请先量电视柜的宽度和深度，再对照说明书里的底座尺寸，确认两个支脚都能平稳放在柜面上。',
     '测量柜面宽度和深度；对照底座尺寸；确认支脚放稳', 'DEMO-TV', 'TCL 电视', '京东'],
    ['找不到电视遥控器时，可以先怎么排查？',
     '先看看沙发缝和茶几旁，再问家人上次把遥控器放在哪里。急着开机的话，可以按说明书查找机身上的电源键。',
     '检查常用位置；询问上次使用的人；按说明书找机身电源键', '', 'TCL 电视', '京东'],
]
PARTS = {'[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml',
         'xl/_rels/workbook.xml.rels', 'xl/worksheets/sheet1.xml'}
NAMESPACE = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'


def regenerate():
    with TemporaryDirectory() as staging:
        writer = Path(staging) / 'batch-xlsx.py'
        writer.write_bytes(subprocess.check_output(['git', 'show', WRITER], cwd=ROOT))
        raw = Path(staging) / 'raw.xlsx'
        subprocess.run([sys.executable, writer, raw], input=json.dumps(ROWS).encode(), check=True)
        # Keep the writer's XML verbatim. Fixed metadata and stored ZIP entries
        # make the small workbook byte-reproducible across zlib versions.
        with ZipFile(raw) as source, ZipFile(ASSET, 'w') as target:
            for name in source.namelist():
                info = ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
                info.create_system = 3
                target.writestr(info, source.read(name))


class AssignmentTemplateTest(unittest.TestCase):
    def test_packaged_template(self):
        with ZipFile(ASSET) as workbook:
            self.assertCountEqual(workbook.namelist(), PARTS)
            book = ET.fromstring(workbook.read('xl/workbook.xml'))
            sheet, = book.findall(f'.//{NAMESPACE}sheet')
            self.assertEqual(sheet.get('name'), '练播作业')
            self.assertEqual(sheet.get('state', 'visible'), 'visible')
            worksheet = ET.fromstring(workbook.read('xl/worksheets/sheet1.xml'))

        for tag in ('f', 'mergeCell'):
            self.assertIsNone(worksheet.find(f'.//{NAMESPACE}{tag}'))
        for col in worksheet.findall(f'.//{NAMESPACE}col'):
            self.assertIn(col.get('hidden'), (None, '0', 'false'))

        rows = worksheet.findall(f'{NAMESPACE}sheetData/{NAMESPACE}row')
        self.assertEqual(len(rows), len(ROWS))
        for i, (row, expected) in enumerate(zip(rows, ROWS), 1):
            cells = row.findall(f'{NAMESPACE}c')
            self.assertEqual([c.get('r') for c in cells], [f'{col}{i}' for col in 'ABCDEF'])
            self.assertTrue(all(c.get('t') == 'inlineStr' for c in cells))
            actual = [c.findtext(f'{NAMESPACE}is/{NAMESPACE}t') for c in cells]
            self.assertEqual(actual, expected)
            if i > 1:
                self.assertEqual(len(actual[2].split('；')), 3)


if __name__ == '__main__':
    if sys.argv[1:] == ['--regenerate']:
        regenerate()
    else:
        unittest.main()
