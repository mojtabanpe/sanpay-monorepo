import { PrismaPg } from '@prisma/adapter-pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';

export function auditContext(
  actor: { id: string; name: string; role: string },
  action: string,
  req?: Request,
) {
  const id = req?.headers['x-request-id'] ?? req?.headers['x-correlation-id'];
  // Only a browser family, never the untrusted header or arbitrary identifiers.
  const userAgent = req?.headers['user-agent']?.match(
    /Edg|Firefox|Chrome|Safari|Opera|curl/i,
  )?.[0];
  return {
    actorAdminId: actor.id,
    actorRole: actor.role,
    actorName: actor.name,
    action,
    ip: req?.ip,
    userAgent,
    requestId:
      typeof id === 'string' &&
      /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)
        ? id
        : randomUUID(),
  };
}
export const auditScope = new AsyncLocalStorage<
  ReturnType<typeof auditContext>
>();

// Both interactive and batch transactions enter through startTransaction.
// Standalone statements need their own transaction for transaction-local
// settings. No session state survives pool reuse or crosses external calls.
export class AuditPg extends PrismaPg {
  override async connect() {
    const driver = await super.connect();
    const start = driver.startTransaction.bind(driver);
    type Tx = Awaited<ReturnType<typeof start>>;
    const command = (tx: Tx, sql: string) =>
      tx.executeRaw({ sql, args: [], argTypes: [] });
    async function abort(tx: Tx) {
      try {
        await command(tx, 'ROLLBACK');
      } finally {
        await tx.rollback();
      }
    }
    driver.startTransaction = async (level) => {
      const context = auditScope.getStore();
      const tx = await start(level);
      if (context) {
        try {
          await tx.queryRaw({
            sql: "SELECT set_config('sanpay.audit', $1, true)",
            args: [JSON.stringify(context)],
            argTypes: [{ scalarType: 'string', arity: 'scalar' }],
          });
        } catch (error) {
          await abort(tx);
          throw error;
        }
      }
      return tx;
    };
    async function single<T>(run: (tx: Tx) => Promise<T>) {
      const tx = await driver.startTransaction();
      let result: T;
      try {
        result = await run(tx);
        await command(tx, 'COMMIT');
      } catch (error) {
        await abort(tx);
        throw error;
      }
      await tx.commit();
      return result;
    }
    const query = driver.queryRaw.bind(driver),
      execute = driver.executeRaw.bind(driver);
    driver.queryRaw = (q) =>
      auditScope.getStore() ? single((tx) => tx.queryRaw(q)) : query(q);
    driver.executeRaw = (q) =>
      auditScope.getStore() ? single((tx) => tx.executeRaw(q)) : execute(q);
    return driver;
  }
}
