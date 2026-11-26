import { walletFor } from './lib/signers.mjs';

try { console.log(walletFor(process.argv[2] || 'DA_DEPLOYER').address); }
catch (error) { console.error(error.message); process.exitCode = 1; }
