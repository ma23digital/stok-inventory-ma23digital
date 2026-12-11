import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";

export async function GET(req: NextRequest) {
  const limitParam = Number(req.nextUrl.searchParams.get("limit") ?? "50");
  const limit = Number.isInteger(limitParam) && limitParam > 0 ? Math.min(limitParam, 200) : 50;

  try {
    const logsResult = await db.query(
      `
      SELECT
        sl.id,
        sl.product_id,
        p.sku,
        p.name AS product_name,
        sl.type,
        sl.qty,
        sl.unit_price::float8 AS unit_price,
        COALESCE(sl.unit_buy_price, p.buy_price)::float8 AS unit_buy_price,
        COALESCE(sl.unit_sell_price, p.sell_price)::float8 AS unit_sell_price,
        p.buy_price::float8 AS current_buy_price,
        (sl.qty * sl.unit_price)::float8 AS total_amount,
        CASE
          WHEN sl.type = 'OUT'
            THEN (sl.qty * (sl.unit_price - COALESCE(sl.unit_buy_price, p.buy_price)))::float8
          ELSE 0::float8
        END AS realized_profit,
        sl.note,
        sl.created_at
      FROM stock_logs sl
      LEFT JOIN products p ON p.id = sl.product_id
      ORDER BY sl.created_at DESC, sl.id DESC
      LIMIT $1
      `,
      [limit]
    );

    const summaryResult = await db.query(
      `
      SELECT
        COALESCE(
          SUM(CASE WHEN sl.type = 'OUT' THEN sl.qty * sl.unit_price ELSE 0 END),
          0
        )::float8 AS total_revenue,
        COALESCE(
          SUM(CASE WHEN sl.type = 'OUT' THEN sl.qty * COALESCE(sl.unit_buy_price, p.buy_price) ELSE 0 END),
          0
        )::float8 AS total_cogs,
        COALESCE(
          SUM(CASE WHEN sl.type = 'OUT' THEN sl.qty * (sl.unit_price - COALESCE(sl.unit_buy_price, p.buy_price)) ELSE 0 END),
          0
        )::float8 AS gross_profit,
        COALESCE(
          SUM(CASE WHEN sl.type = 'IN' THEN sl.qty * sl.unit_price ELSE 0 END),
          0
        )::float8 AS total_stock_in_value
      FROM stock_logs sl
      LEFT JOIN products p ON p.id = sl.product_id
      `
    );

    return NextResponse.json({
      summary: summaryResult.rows[0],
      data: logsResult.rows,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to fetch transactions";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const client = await db.connect();

  try {
    const body = await req.json();
    const productId = Number(body.product_id);
    const type = String(body.type ?? "").toUpperCase();
    const qty = Number(body.qty);
    const note = body.note ? String(body.note).trim() : null;
    const shouldUpdateBuyPrice = Boolean(body.update_buy_price);

    if (!Number.isInteger(productId) || productId <= 0) {
      return NextResponse.json({ error: "product_id tidak valid" }, { status: 400 });
    }

    if (type !== "IN" && type !== "OUT") {
      return NextResponse.json({ error: "Tipe mutasi harus IN atau OUT" }, { status: 400 });
    }

    if (!Number.isInteger(qty) || qty <= 0) {
      return NextResponse.json({ error: "Qty harus bilangan bulat lebih dari 0" }, { status: 400 });
    }

    await client.query("BEGIN");

    const prodRes = await client.query(
      `
      SELECT id, sku, name, stock, buy_price::float8 AS buy_price, sell_price::float8 AS sell_price
      FROM products
      WHERE id = $1
      FOR UPDATE
      `,
      [productId]
    );

    if (prodRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Produk tidak ditemukan" }, { status: 404 });
    }

    const product = prodRes.rows[0];
    const unitPrice =
      body.unit_price !== undefined && body.unit_price !== null && body.unit_price !== ""
        ? Number(body.unit_price)
        : type === "OUT"
        ? Number(product.sell_price)
        : Number(product.buy_price);

    if (Number.isNaN(unitPrice) || unitPrice < 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "unit_price tidak valid" }, { status: 400 });
    }

    if (type === "OUT" && Number(product.stock) < qty) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: `Stok tidak cukup. Tersedia: ${product.stock}, diminta: ${qty}` },
        { status: 409 }
      );
    }

    const updatedProdRes = await client.query(
      `
      UPDATE products
      SET
        stock = CASE WHEN $1 = 'IN' THEN stock + $2 ELSE stock - $2 END,
        buy_price = CASE WHEN $1 = 'IN' AND $5 THEN $3 ELSE buy_price END,
        updated_at = NOW()
      WHERE id = $4
      RETURNING
        id,
        sku,
        name,
        stock,
        buy_price::float8 AS buy_price,
        sell_price::float8 AS sell_price
      `,
      [type, qty, unitPrice, productId, shouldUpdateBuyPrice]
    );

    const updatedProduct = updatedProdRes.rows[0];
    const unitBuyPrice =
      type === "IN" && shouldUpdateBuyPrice
        ? Number(updatedProduct.buy_price)
        : Number(product.buy_price);
    const unitSellPrice =
      type === "OUT" ? unitPrice : Number(product.sell_price);

    const logRes = await client.query(
      `
      INSERT INTO stock_logs (
        product_id,
        type,
        qty,
        unit_price,
        unit_buy_price,
        unit_sell_price,
        note
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING
        id,
        product_id,
        type,
        qty,
        unit_price::float8 AS unit_price,
        unit_buy_price::float8 AS unit_buy_price,
        unit_sell_price::float8 AS unit_sell_price,
        note,
        created_at
      `,
      [productId, type, qty, unitPrice, unitBuyPrice, unitSellPrice, note]
    );

    await client.query("COMMIT");

    return NextResponse.json(
      {
        data: {
          transaction: logRes.rows[0],
          product: updatedProduct,
        },
      },
      { status: 201 }
    );
  } catch (error) {
    await client.query("ROLLBACK");
    const message = error instanceof Error ? error.message : "Transaction failed";
    return NextResponse.json({ error: message }, { status: 500 });
  } finally {
    client.release();
  }
}