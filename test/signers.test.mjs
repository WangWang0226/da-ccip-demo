import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { walletFor } from '../script/lib/signers.mjs';

test('signers accept hex keys with either prefix and check configured addresses', () => {
  const wallet = ethers.Wallet.createRandom();
  for (const key of [wallet.privateKey, wallet.privateKey.slice(2)]) {
    assert.equal(walletFor('DA_DEPLOYER', { DA_DEPLOYER_PRIVATE_KEY: key, DA_DEPLOYER: wallet.address }).address, wallet.address);
    assert.equal(walletFor('LOB1', { LOB1_PRIVATE_KEY: key, LOB1_ADMIN: wallet.address }).address, wallet.address);
  }
  assert.throws(() => walletFor('LOB1', { LOB1_PRIVATE_KEY: wallet.privateKey, LOB1_ADMIN: ethers.constants.AddressZero }), /signer differs/);
});

test('each LoB uses only its own key; invalid keys never appear in errors', () => {
  const first = ethers.Wallet.createRandom();
  const second = ethers.Wallet.createRandom();
  const env = { DA_DEPLOYER_PRIVATE_KEY: first.privateKey, LOB1_PRIVATE_KEY: first.privateKey, LOB2_PRIVATE_KEY: second.privateKey };
  assert.equal(walletFor('LOB2', env).address, second.address);
  assert.throws(() => walletFor('LOB3', env), /Set a valid LOB3_PRIVATE_KEY/);
  assert.throws(() => walletFor('LOB1', { LOB1_PRIVATE_KEY: 'sensitive-invalid-key' }), error => !error.message.includes('sensitive-invalid-key'));
  assert.throws(() => walletFor('DA_DEPLOYER', { DA_DEPLOYER_PRIVATE_KEY: '0'.repeat(64) }), /Invalid DA_DEPLOYER_PRIVATE_KEY/);
});
