import { Connection, PublicKey, Keypair, Transaction } from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotent,
  getTransferFeeAmount,
  unpackAccount,
  TOKEN_2022_PROGRAM_ID,
  withdrawWithheldTokensFromAccounts,
  getAssociatedTokenAddressSync,
  createTransferCheckedInstruction,
} from "@solana/spl-token";
import { Program, AnchorProvider, Wallet } from "@coral-xyz/anchor";

import bs58 from "bs58";
import dotenv from "dotenv";

dotenv.config();

// Initialize connection to Solana
const connection = new Connection(
  process.env.RPC_URL || "https://api.devnet.solana.com",
  "confirmed"
);

// Load wallet from private key in .env
if (!process.env.PAYER_PRIVATE_KEY) {
  throw new Error("PAYER_PRIVATE_KEY is not defined in .env file");
}
const payer = Keypair.fromSecretKey(
  bs58.decode(process.env.PAYER_PRIVATE_KEY)
);

const creator = Keypair.fromSecretKey(
  bs58.decode(process.env.CREATOR_PRIVATE_KEY)
);

// Configuration
const MINT_ADDRESS = process.env.TOKEN_MINT_ADDRESS;
const DESTINATION_WALLET = process.env.DESTINATION_WALLET;

console.log("MINT_ADDRESS:", MINT_ADDRESS);
console.log("DESTINATION_WALLET:", DESTINATION_WALLET);

async function withdrawFees(connection, payer, mint, destinationAccount) {
  try {
    console.log("\nCollecting fees...");
    // Get all accounts that hold the token
    const accounts = await connection.getProgramAccounts(
      TOKEN_2022_PROGRAM_ID,
      {
        commitment: "confirmed",
        filters: [
          {
            memcmp: {
              offset: 0,
              bytes: mint.toString(),
            },
          },
        ],
      }
    );

    console.log("Total accounts found:", accounts.length);

    // Filter accounts with fees to withdraw
    const accountsWithFees = accounts
      .map((account) => {
        const unpacked = unpackAccount(
          account.pubkey,
          account.account,
          TOKEN_2022_PROGRAM_ID
        );
        const feeAmount = getTransferFeeAmount(unpacked);
        return {
          pubkey: account.pubkey,
          hasFees: feeAmount !== null && feeAmount.withheldAmount > BigInt(0),
        };
      })
      .filter((account) => account.hasFees)
      .map((account) => account.pubkey);

    console.log("Accounts with fees:", accountsWithFees.length);

    if (accountsWithFees.length === 0) {
      console.log("No fees to withdraw");
      return null;
    }

    // Process accounts in smaller batches
    const BATCH_SIZE = 20; // Reduced batch size
    let totalWithdrawn = 0;
    let failedBatches = 0;
    
    for (let i = 0; i < accountsWithFees.length; i += BATCH_SIZE) {
      const batch = accountsWithFees.slice(i, i + BATCH_SIZE);
      const batchNumber = Math.floor(i/BATCH_SIZE) + 1;
      const totalBatches = Math.ceil(accountsWithFees.length/BATCH_SIZE);
      
      console.log(`\nProcessing batch ${batchNumber} of ${totalBatches} (${batch.length} accounts)`);
      
      try {
        const withdrawTx = await withdrawWithheldTokensFromAccounts(
          connection,
          payer,
          mint,
          destinationAccount,
          creator,
          [],
          batch
        );
        
        if (withdrawTx) {
          totalWithdrawn += batch.length;
          console.log(`✅ Successfully processed batch ${batchNumber}`);
        }
      } catch (error) {
        failedBatches++;
        console.error(`❌ Failed to process batch ${batchNumber}:`, error.message);
        
        // If we've failed too many times, stop processing
        if (failedBatches >= 3) {
          console.error("Too many failed batches, stopping process");
          break;
        }
      }
      
      // Add a small delay between batches to avoid rate limiting
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    console.log(`\nProcessing complete:`);
    console.log(`- Total accounts processed: ${totalWithdrawn}`);
    console.log(`- Failed batches: ${failedBatches}`);
    return totalWithdrawn;
  } catch (error) {
    console.error("Error withdrawing fees:", error);
    throw error;
  }
}

async function withdrawFeesAndDeposit() {
  try {
    if (!MINT_ADDRESS || !DESTINATION_WALLET) {
      throw new Error(
        "MINT_ADDRESS or DESTINATION_WALLET is not defined in .env file"
      );
    }

    const mint = new PublicKey(MINT_ADDRESS);
    const destinationWallet = new PublicKey(DESTINATION_WALLET);

    // Get or create destination account
    const destinationAccount = await createAssociatedTokenAccountIdempotent(
      connection,
      payer,
      mint,
      destinationWallet,
      {},
      TOKEN_2022_PROGRAM_ID
    );

    // Get balance before withdrawal
    const balanceBefore = await connection.getTokenAccountBalance(
      destinationAccount
    );
    const beforeAmount = balanceBefore.value.uiAmount || 0;
    console.log("Before amount:", beforeAmount);

    // Withdraw fees
    const withdrawTx = await withdrawFees(
      connection,
      payer,
      mint,
      destinationAccount
    );

    if (withdrawTx) {
      console.log("Withdrawal transaction successful!");
      // Get balance after withdrawal
      const balanceAfter = await connection.getTokenAccountBalance(
        destinationAccount
      );
      const afterAmount = balanceAfter.value.uiAmount || 0;
      console.log(`Fees withdrawn: ${afterAmount - beforeAmount} tokens`);
    }
  } catch (error) {
    console.error("Error in withdraw and deposit routine:", error);
  }
}

// Execute the withdrawal
withdrawFeesAndDeposit();
