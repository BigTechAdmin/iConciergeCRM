/* =============================================================================
 * quietPool — a connection pool that cannot take the whole suite down with it.
 *
 * node-postgres emits 'error' ON THE POOL when a connection it is holding idle
 * dies, and in node an 'error' event with no listener is an uncaught exception.
 * It therefore kills the process whatever try/catch it happens inside, because
 * it does not arrive through the call stack at all: it arrives later, from the
 * socket.
 *
 * Every suite in here builds a throwaway database and then drops it WITH
 * (FORCE) at the end, and FORCE terminates any backend still attached to it. So
 * one connection that had not quite finished closing when the drop landed was
 * enough to crash a run AFTER every assertion in it had already passed. That is
 * the worst shape a test failure can take: forty green checks and a non-zero
 * exit, which the gate reads as a failing suite, which sends somebody looking
 * for a defect in the product that is not there.
 *
 * It was seen once, on the upgrade-path suite, and once is enough: the gate is
 * the thing this project settles arguments with, so a gate that fails for a
 * reason that is not the code is worse than no gate.
 *
 * THE LISTENER IS EMPTY ON PURPOSE, and that is the whole of what this changes.
 * Losing an idle connection to a database the suite is deliberately destroying
 * is not news. Nothing else is suppressed: a query that fails still rejects its
 * own promise, a connection that cannot be made still throws where it is made,
 * and every assertion still reads what it read before.
 * ===========================================================================*/
const { Pool } = require('pg');

module.exports = function quietPool(...args) {
  const p = new Pool(...args);
  p.on('error', () => {});
  return p;
};
