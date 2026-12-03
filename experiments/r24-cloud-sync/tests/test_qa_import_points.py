"""Standard template key points: the staged importer splits 评分要点 on semicolons only."""
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from test_assignment_template import ROWS

ROOT = Path(__file__).resolve().parents[1]
QA3_ZIP = ROOT.parent / 'r24-paraformer-excel-release' / 'site-only.zip'
QA3_ZIP_SHA256 = '65ce635c9987c033d0963502a88ee56795a5afcdd0308ca5bab116e3b04eeaa9'
NODE = shutil.which('node')

spec = importlib.util.spec_from_file_location('stage_site', ROOT / 'stage-site.py')
stage_site = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stage_site)

RUNNER = r'''
import { pathToFileURL } from 'node:url';
const [modulePath] = process.argv.slice(1);
const { extractQA } = await import(pathToFileURL(modulePath));
const cases = JSON.parse(await new Promise(done => {
  let text = ''; process.stdin.on('data', chunk => text += chunk); process.stdin.on('end', () => done(text));
}));
const out = cases.map(parsed => {
  try { return { rows: extractQA(parsed).map(row => row.keyPoints) }; }
  catch (error) { return { error: String(error.message) }; }
});
process.stdout.write(JSON.stringify(out));
'''


def table(header, points):
    return {'blocks': [{'kind': 'table', 'rows': [
        {'cells': ['题目', '参考话术', header], 'locator': '第1行'},
        {'cells': ['放上电视柜前要量哪些尺寸？', '先量宽度和深度。', points], 'locator': '第2行'},
    ]}]}


class StandardKeyPointsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not NODE:
            raise RuntimeError('Node.js 22+ is required to run the staged question importer')
        cls.work = TemporaryDirectory()
        with QA3_ZIP.open('rb') as file:
            assert hashlib.file_digest(file, 'sha256').hexdigest() == QA3_ZIP_SHA256
        with ZipFile(QA3_ZIP) as archive:
            manifest = archive.read('static-manifest.json')
            assert hashlib.sha256(manifest).hexdigest() == stage_site.BASE_PIN
            source = archive.read('lib/qa-import.js')
        assert hashlib.sha256(source).hexdigest() == json.loads(manifest)['files']['lib/qa-import.js']
        cls.base = Path(cls.work.name) / 'base-qa-import.js'
        cls.base.write_bytes(source)
        cls.patched = Path(cls.work.name) / 'qa-import.js'
        cls.patched.write_bytes(source)
        stage_site.update_qa_import(cls.patched)

    @classmethod
    def tearDownClass(cls):
        cls.work.cleanup()

    def run_cases(self, module, cases):
        result = subprocess.run([NODE, '--input-type=module', '-e', RUNNER, str(module)],
                                input=json.dumps(cases, ensure_ascii=False), capture_output=True,
                                text=True, check=True)
        return json.loads(result.stdout)

    def points(self, header, cell, module=None):
        result, = self.run_cases(module or self.patched, [table(header, cell)])
        self.assertNotIn('error', result)
        return result['rows'][0]

    def test_point_keeps_enumeration_marks_and_commas(self):
        cell = '测量柜面宽度、深度；对照底座尺寸，确认支脚放稳；HDMI 2.1, eARC'
        self.assertEqual(self.points('评分要点', cell),
                         ['测量柜面宽度、深度', '对照底座尺寸，确认支脚放稳', 'HDMI 2.1, eARC'])
        # The unpatched QA3 importer fragments the same cell; this is the defect being fixed.
        self.assertEqual(self.points('评分要点', cell, self.base),
                         ['测量柜面宽度', '深度', '对照底座尺寸', '确认支脚放稳', 'HDMI 2.1', 'eARC'])

    def test_semicolons_and_line_breaks_still_separate_points(self):
        self.assertEqual(self.points('评分要点', ' 甲 ;乙\r\n丙；；\n'), ['甲', '乙', '丙'])
        self.assertEqual(self.points('评分要点', ''), [])
        self.assertEqual(self.points('评分要点', None), [])

    def test_shipped_template_rows_are_unchanged(self):
        for row in ROWS[1:]:
            self.assertEqual(self.points('评分要点', row[2]), row[2].split('；'))

    def test_other_point_headers_and_json_keep_qa3_splitting(self):
        for header in ('要点', '评分点', '关键点', 'keypoints'):
            with self.subTest(header=header):
                self.assertEqual(self.points(header, '甲、乙，丙；丁'), ['甲', '乙', '丙', '丁'])
        parsed = {'format': 'json', 'jsonData': [{'question': '放上电视柜前要量哪些尺寸？',
                                                  'answer': '先量宽度和深度。', '要点': '甲、乙'}]}
        base, patched = (self.run_cases(module, [parsed])[0] for module in (self.base, self.patched))
        self.assertEqual(patched, base)
        self.assertEqual(patched['rows'], [['甲', '乙']])

    def test_twelve_point_limit_still_applies(self):
        result, = self.run_cases(self.patched, [table('评分要点', '；'.join(f'要点{i}' for i in range(13)))])
        self.assertIn('要点超过12条', result['error'])
        self.assertEqual(len(self.points('评分要点', '；'.join(f'要点、{i}' for i in range(12)))), 12)

    def test_patch_requires_the_exact_qa3_source(self):
        with self.assertRaisesRegex(ValueError, 'no longer matches'):
            stage_site.update_qa_import(self.patched)


if __name__ == '__main__':
    unittest.main()
