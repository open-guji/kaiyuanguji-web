"""COS proof/ 旧图清理：只认四段键、五种文件名；index.json 等一概不碰。"""
import os, sys, unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import cos_proof_sprites_delete as m  # noqa: E402


class Classify(unittest.TestCase):
    def test_deletes_only_old_image_names(self):
        for k in ['proof/b/001/c0123456789abcdef.webp', 'proof/b/001/a0123456789abcdef.webp', 'proof/b/001/ex-001.webp',
                  'proof/b/001/ex-001-b.webp', 'proof/b/001/alt-001.webp', 'proof/b/001/p0012.webp']:
            self.assertIsNotNone(m.classify(k), k)

    def test_keeps_everything_else(self):
        for k in ['proof/index.json', 'proof/b/001/index.json', 'proof/b/001/assets.json', 'proof/b/001/c123.webp',
                  'proof/b/001/x/c0123456789abcdef.webp', 'iiif/b/001/p0012.webp', 'proof/b/001/c0123456789abcdef.png']:
            self.assertIsNone(m.classify(k), k)


if __name__ == '__main__':
    unittest.main()
