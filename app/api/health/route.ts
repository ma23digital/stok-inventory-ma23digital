import { NextResponse } from "next/server";
import { Pool } from "pg";

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL?.includes("localhost")
    ? false
    : { rejectUnauthorized: false },
});

export async function GET() {
  const startedAt = Date.now();
  try {
    const result = await pool.query(
      "SELECT current_database() AS db_name, current_user AS db_user, now() AS server_time"
    );
    return NextResponse.json({
      status: "ok",
      latencyMs: Date.now() - startedAt,
      data: result.rows[0],
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown DB error";
    return NextResponse.json(
      {
        status: "error",
        latencyMs: Date.now() - startedAt,
        message,
      },
      { status: 500 }
    );
  }
}