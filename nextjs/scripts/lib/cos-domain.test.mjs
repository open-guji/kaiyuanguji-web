import test from 'node:test';
import assert from 'node:assert/strict';
import { cosUploadClientOptions } from './cos-domain.mjs';

test('没开开关：用标准域名（不传 Domain）', () => {
    assert.deepEqual(cosUploadClientOptions({ COS_BUCKET: 'b-1' }), {});
    assert.deepEqual(cosUploadClientOptions({ COS_BUCKET: 'b-1', COS_UPLOAD_ACCELERATE: '0' }), {});
});
test('开了开关：走加速域名', () => {
    assert.deepEqual(cosUploadClientOptions({ COS_BUCKET: 'b-1', COS_UPLOAD_ACCELERATE: '1' }), { Domain: 'b-1.cos.accelerate.myqcloud.com' });
});
test('开了开关但没有桶名：不乱拼域名', () => {
    assert.deepEqual(cosUploadClientOptions({ COS_UPLOAD_ACCELERATE: '1' }), {});
});
