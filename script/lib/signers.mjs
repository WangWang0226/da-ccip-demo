import { ethers } from 'ethers';

export function walletFor(role, env = process.env) {
  if (!['DA_DEPLOYER', 'LOB1', 'LOB2', 'LOB3'].includes(role)) throw new Error('Unknown signing role');
  const field = `${role}_PRIVATE_KEY`;
  const value = env[field]?.trim();
  if (!value || !/^(0x)?[a-fA-F0-9]{64}$/.test(value)) throw new Error(`Set a valid ${field}`);
  let wallet;
  try { wallet = new ethers.Wallet(value.startsWith('0x') ? value : `0x${value}`); }
  catch { throw new Error(`Invalid ${field}`); }
  const addressField = role === 'DA_DEPLOYER' ? role : `${role}_ADMIN`;
  const expected = env[addressField];
  if (expected && expected.toLowerCase() !== wallet.address.toLowerCase()) {
    throw new Error(`${field} signer differs from ${addressField}`);
  }
  return wallet;
}
