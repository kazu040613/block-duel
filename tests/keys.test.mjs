// 操作設定のテスト:  npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultKeys, assignKey, clearKey, gameCodeMap, keyLabel, SLOTS } from '../js/keys.js';

test('初期設定', () => {
  const k = defaultKeys();
  assert.deepEqual(k.left, ['KeyJ']);
  assert.deepEqual(k.hard, ['ShiftLeft', 'ShiftRight']);
  assert.equal(gameCodeMap(k).KeyW, 'hold');
  assert.equal(gameCodeMap(k).Space, undefined); // Space は準備OK用でゲーム中は何もしない
});

test('キーを変えると、前のキーは効かなくなる', () => {
  const k = defaultKeys();
  assignKey(k, 'left', 0, 'ArrowLeft');
  const m = gameCodeMap(k);
  assert.equal(m.ArrowLeft, 'left');
  assert.equal(m.KeyJ, undefined);
});

test('2つ目のキーを追加できる (最大 SLOTS 個)', () => {
  const k = defaultKeys();
  assignKey(k, 'left', 1, 'ArrowLeft');
  assert.deepEqual(k.left, ['KeyJ', 'ArrowLeft']);
  assignKey(k, 'left', 2, 'KeyQ');
  assert.equal(k.left.length, SLOTS);
});

test('ほかの操作で使っているキーを割り当てると、そちらからは外れる', () => {
  const k = defaultKeys();
  const removed = assignKey(k, 'left', 0, 'KeyA'); // A は左回転
  assert.equal(removed, 'ccw');
  assert.deepEqual(k.ccw, []);
  assert.equal(gameCodeMap(k).KeyA, 'left');
});

test('準備OK のキーは、ゲーム中の操作と同じでもよい', () => {
  const k = defaultKeys();
  assignKey(k, 'hard', 0, 'Space');
  assert.deepEqual(k.ready, ['Space']);
  assert.equal(gameCodeMap(k).Space, 'hard');
});

test('キーを削除できる', () => {
  const k = defaultKeys();
  clearKey(k, 'hard', 0);
  assert.deepEqual(k.hard, ['ShiftRight']);
});

test('キーの表示名', () => {
  assert.equal(keyLabel('KeyA'), 'A');
  assert.equal(keyLabel('ShiftLeft'), '左Shift');
  assert.equal(keyLabel('ArrowUp'), '↑');
  assert.equal(keyLabel('Digit3'), '3');
  assert.equal(keyLabel('Numpad5'), 'テンキー5');
});
