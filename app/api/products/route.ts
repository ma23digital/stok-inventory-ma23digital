import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("q")?.trim() ?? "";

  try {
    const params: string[] = [];
    let whereSql = "";
    if (q) {
      params.push(`%${q}%`);
      whereSql = "WHERE p.name ILIKE $1 OR p.sku ILIKE $1";
    }

    const result = await db.query(
      `
      SELECT
        p.id,
        p.sku,
        p.name,
        p.stock,
        p.buy_price::float8 AS buy_price,
        p.sell_price::float8 AS sell_price,
        (p.stock * p.buy_price)::float8 AS stock_cost_value,
        (p.stock * p.sell_price)::float8 AS stock_retail_value,
        p.created_at,
        p.updated_at
      FROM products p
      ${whereSql}
      ORDER BY p.id DESC
      `,
      params
    );

    return NextResponse.json({ data: result.rows });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to fetch products";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const sku = String(body.sku ?? "").trim();
    const name = String(body.name ?? "").trim();
    const stock = Number(body.stock ?? 0);
    const buyPrice = Number(body.buy_price ?? 0);
    const sellPrice = Number(body.sell_price ?? 0);

    if (!sku || !name) {
      return NextResponse.json(
        { error: "SKU dan nama produk wajib diisi" },
        { status: 400 }
      );
    }

    if (!Number.isInteger(stock) || stock < 0 || buyPrice < 0 || sellPrice < 0) {
      return NextResponse.json(
        { error: "Stok harus bilangan bulat >= 0, dan harga tidak boleh negatif" },
        { status: 400 }
      );
    }

    const result = await db.query(
      `
      INSERT INTO products (sku, name, stock, buy_price, sell_price)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING
        id,
        sku,
        name,
        stock,
        buy_price::float8 AS buy_price,
        sell_price::float8 AS sell_price,
        created_at,
        updated_at
      `,
      [sku, name, stock, buyPrice, sellPrice]
    );

    return NextResponse.json({ data: result.rows[0] }, { status: 201 });
  } catch (error: unknown) {
    const pgErr = error as { code?: string; message?: string };
    if (pgErr.code === "23505") {
      return NextResponse.json({ error: "SKU sudah terdaftar" }, { status: 409 });
    }
    return NextResponse.json(
      { error: pgErr.message ?? "Failed to create product" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const body = await req.json();
    const id = Number(body.id);

    if (!Number.isInteger(id) || id <= 0) {
      return NextResponse.json({ error: "ID produk tidak valid" }, { status: 400 });
    }

    const fields: string[] = [];
    const values: unknown[] = [];
    let idx = 1;

    if (body.sku !== undefined) {
      const sku = String(body.sku).trim();
      if (!sku) return NextResponse.json({ error: "SKU tidak boleh kosong" }, { status: 400 });
      fields.push(`sku = $${idx++}`);
      values.push(sku);
    }

    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) return NextResponse.json({ error: "Nama produk tidak boleh kosong" }, { status: 400 });
      fields.push(`name = $${idx++}`);
      values.push(name);
    }

    if (body.buy_price !== undefined) {
      const buyPrice = Number(body.buy_price);
      if (Number.isNaN(buyPrice) || buyPrice < 0) {
        return NextResponse.json({ error: "Harga beli tidak valid" }, { status: 400 });
      }
      fields.push(`buy_price = $${idx++}`);
      values.push(buyPrice);
    }

    if (body.sell_price !== undefined) {
      const sellPrice = Number(body.sell_price);
      if (Number.isNaN(sellPrice) || sellPrice < 0) {
        return NextResponse.json({ error: "Harga jual tidak valid" }, { status: 400 });
      }
      fields.push(`sell_price = $${idx++}`);
      values.push(sellPrice);
    }

    if (body.stock !== undefined) {
      const stock = Number(body.stock);
      if (!Number.isInteger(stock) || stock < 0) {
        return NextResponse.json({ error: "Stok harus bilangan bulat >= 0" }, { status: 400 });
      }
      fields.push(`stock = $${idx++}`);
      values.push(stock);
    }

    if (fields.length === 0) {
      return NextResponse.json({ error: "Tidak ada field yang diperbarui" }, { status: 400 });
    }

    fields.push("updated_at = NOW()");
    values.push(id);

    const result = await db.query(
      `
      UPDATE products
      SET ${fields.join(", ")}
      WHERE id = $${idx}
      RETURNING
        id,
        sku,
        name,
        stock,
        buy_price::float8 AS buy_price,
        sell_price::float8 AS sell_price,
        created_at,
        updated_at
      `,
      values
    );

    if (result.rowCount === 0) {
      return NextResponse.json({ error: "Produk tidak ditemukan" }, { status: 404 });
    }

    return NextResponse.json({ data: result.rows[0] });
  } catch (error: unknown) {
    const pgErr = error as { code?: string; message?: string };
    if (pgErr.code === "23505") {
      return NextResponse.json({ error: "SKU sudah dipakai produk lain" }, { status: 409 });
    }
    return NextResponse.json(
      { error: pgErr.message ?? "Failed to update product" },
      { status: 500 }
    );
  }
}