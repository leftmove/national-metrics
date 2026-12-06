import * as duckdb from "@duckdb/duckdb-wasm";
import duckdbWasm from "@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url";
import mvpWorker from "@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url";
import duckdbWasmEh from "@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url";
import ehWorker from "@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url";

const BUNDLES = {
  mvp: {
    mainModule: duckdbWasm,
    mainWorker: mvpWorker,
  },
  eh: {
    mainModule: duckdbWasmEh,
    mainWorker: ehWorker,
  },
};

function rowsFrom(table) {
  const names = table.schema.fields.map((field) => field.name);
  return table.toArray().map((row) => {
    const out = {};
    for (const name of names) {
      let value = row[name];
      if (typeof value === "bigint") value = Number(value);
      out[name] = value ?? null;
    }
    return out;
  });
}

export async function query(connection, sql, params = []) {
  const statement = await connection.prepare(sql);
  try {
    const table = await statement.query(...params);
    return rowsFrom(table);
  } finally {
    await statement.close();
  }
}

export async function openDatabase() {
  const url = import.meta.env.VITE_DATABASE_URL || (import.meta.env.DEV ? "/national.duckdb" : "");
  if (!url) {
    throw new Error("Set VITE_DATABASE_URL to the hosted national.duckdb URL.");
  }
  const databaseUrl = new URL(url, location.origin).href;

  const bundle = await duckdb.selectBundle(BUNDLES);
  const worker = new Worker(bundle.mainWorker);
  const database = new duckdb.AsyncDuckDB(new duckdb.ConsoleLogger(), worker);
  await database.instantiate(bundle.mainModule, bundle.pthreadWorker);
  await database.open({
    filesystem: { allowFullHTTPReads: false, forceFullHTTPReads: false },
  });
  await database.registerFileURL("national.duckdb", databaseUrl, duckdb.DuckDBDataProtocol.HTTP, false);

  const connection = await database.connect();
  await connection.query("ATTACH 'national.duckdb' AS data (READ_ONLY)");
  await connection.query("USE data");
  return connection;
}
