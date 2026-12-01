import { prisma, Tx } from '../db/prisma';

/** Read (and advance) a Postgres sequence used for human readable numbers. */
export async function nextSequenceValue(name: string, tx?: Tx): Promise<bigint> {
  const client = tx ?? prisma;
  const rows = await client.$queryRaw<{ nextval: bigint }[]>`SELECT nextval(${name}::regclass) AS nextval`;
  const value = rows[0]?.nextval;
  if (value === undefined) throw new Error(`Sequence ${name} does not exist`);
  return typeof value === 'bigint' ? value : BigInt(String(value));
}

export async function nextMemberNumber(tx?: Tx): Promise<string> {
  const n = await nextSequenceValue('member_number_seq', tx);
  return `MBP-${n.toString().padStart(6, '0')}`;
}

export async function nextReceiptNumber(tx?: Tx): Promise<string> {
  const n = await nextSequenceValue('receipt_number_seq', tx);
  const year = new Date().getFullYear();
  return `RCP-${year}-${n.toString().padStart(6, '0')}`;
}
