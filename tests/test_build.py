import tempfile
from pathlib import Path
import unittest
from zipfile import ZipFile

from build import index_documents


class Importer(unittest.TestCase):
    def test_formats_and_offsets(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder/'story.md').write_text('# Bến sông\n\nMột 🛶. Người lái\nđò.', encoding='utf8')
            with ZipFile(folder/'book.docx', 'w') as z:
                z.writestr('word/document.xml', '''<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Phẩm nhỏ</w:t></w:r></w:p>
<w:p><w:r><w:t>Thoát khỏi loài.</w:t></w:r></w:p></w:body></w:document>''')
            data = index_documents(folder)
            self.assertEqual(data['files'], ['book.docx','story.md'])
            self.assertEqual(data['sections'][0][1], 'Phẩm nhỏ')
            self.assertIn('thoat', data['postings'])
            self.assertIn('loai', data['postings'])
            self.assertEqual(data['rows'][-1][1], 'Người lái đò.')
            for row_id, (sid,sentence,page,(pid,start,end,_)) in enumerate(data['rows']):
                paragraph = data['sections'][sid][3][pid][0]
                selected = paragraph.encode('utf-16-le')[2*start:2*end].decode('utf-16-le')
                self.assertEqual(' '.join(selected.split()), sentence)
                self.assertIsNone(page)

    def test_empty(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(SystemExit):
                index_documents(Path(tmp))
