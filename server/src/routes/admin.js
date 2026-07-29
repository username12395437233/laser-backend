import { Router } from "express";
import bcrypt from "bcryptjs";
import fs from "node:fs";
import { q } from "../db.js";
import { signAdminJwt, requireAdmin } from "../auth.js";
import {
  uploadToProduct,
  uploadToMediaLibrary,
  upload,
} from "../utils/multer.js";

const r = Router();

/** AUTH: POST /admin/auth/login */
/**
 * Пример:
 * curl -X POST http://localhost:8000/admin/auth/login \
 *   -H "Content-Type: application/json" \
 *   -d '{"email":"admin@example.com","password":"secret"}'
 * Ответ: { access_token, expires_in }
 */
r.post("/auth/login", async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password)
    return res.status(400).json({ error: "EMAIL_PASSWORD_REQUIRED" });
  const { rows } = await q(
    "SELECT id, email, password_hash, role, is_active FROM users WHERE email=$1",
    [email],
  );
  const user = rows[0];
  if (!user || !user.is_active)
    return res.status(401).json({ error: "INVALID_CREDENTIALS" });
  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) return res.status(401).json({ error: "INVALID_CREDENTIALS" });
  const token = signAdminJwt(user);
  return res.json({
    access_token: token,
    expires_in: Number(process.env.JWT_TTL_SECONDS || 86400),
  });
});

/** ADMIN-ONLY BELOW */
r.use(requireAdmin);

/** POST /admin/uploads (multipart) => { url, filename, mime, size } */
/**
 * Пример:
 * curl -X POST http://localhost:8000/admin/uploads \
 *   -H "Authorization: Bearer <TOKEN>" \
 *   -F file=@./image.jpg
 */
r.post("/uploads", upload.single("file"), async (req, res) => {
  const f = req.file;
  if (!f) return res.status(400).json({ error: "FILE_REQUIRED" });
  const url = `/uploads/${f.filename}`;
  return res.json({
    url,
    filename: f.originalname,
    mime: f.mimetype,
    size: f.size,
  });
});

/** CATEGORIES CRUD (минимум) */
/**
 * POST /admin/categories — создать категорию
 * curl -X POST http://localhost:8000/admin/categories \
 *   -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
 *   -d '{"name":"Laptops","slug":"laptops","parent_id":null,"sort_order":10}'
 */
r.post("/categories", async (req, res) => {
  const {
    name,
    slug,
    parent_id = null,
    is_active = true,
    featured_only = false,
    sort_order = 0,
    description = null,
  } = req.body || {};
  if (!name || !slug)
    return res.status(400).json({ error: "NAME_SLUG_REQUIRED" });
  // path: берём path родителя + /slug или root/slug
  let path = `root/${slug}`;
  if (parent_id) {
    const { rows: pr } = await q("SELECT path FROM categories WHERE id=$1", [
      parent_id,
    ]);
    if (!pr[0]) return res.status(400).json({ error: "PARENT_NOT_FOUND" });
    path = `${pr[0].path}/${slug}`;
  }
  const { rows } = await q(
    `INSERT INTO categories(name,slug,parent_id,path,is_active,featured_only,sort_order,description)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [
      name,
      slug,
      parent_id,
      path,
      is_active,
      featured_only,
      sort_order,
      description,
    ],
  );
  return res.status(201).json(rows[0]);
});

r.get("/categories", async (req, res) => {
  /**
   * GET /admin/categories — список всех категорий
   * curl http://localhost:8000/admin/categories -H "Authorization: Bearer <TOKEN>"
   */
  const { rows } = await q(
    "SELECT * FROM categories ORDER BY parent_id NULLS FIRST, sort_order, id",
  );
  res.json(rows);
});

/** PRODUCTS CRUD (минимум) */
/**
 * POST /admin/products — создать товар
 * curl -X POST http://localhost:8000/admin/products \
 *   -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
 *   -d '{
 *     "name":"MacBook Pro 14", "slug":"mbp-14", "price":199000,
 *     "category_id":1,
 *     "content_html":"<p>Описание</p>",
 *     "specs_html":"<ul><li>Спека</li></ul>"
 *   }'
 */
r.post("/products", async (req, res) => {
  const {
    name,
    slug,
    sku = null,
    price,
    is_active = true,
    is_featured = false,
    category_id,
    primary_image_url = null,
    gallery = [],
    doc_url = null,
    doc_meta = null,
    content_html = null,
    specs_html = null,
  } = req.body || {};

  if (!name || !slug || !Number.isInteger(price) || !category_id) {
    return res
      .status(400)
      .json({ error: "REQUIRED_FIELDS: name, slug, price(int), category_id" });
  }

  try {
    const { rows } = await q(
      `INSERT INTO products(
         name, slug, sku, price, is_active, is_featured, category_id,
         primary_image_url, gallery, doc_url, doc_meta, content_html, specs_html
       ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       RETURNING *`,
      [
        name,
        slug,
        sku,
        price,
        is_active,
        is_featured,
        category_id,
        primary_image_url,
        JSON.stringify(gallery || []),
        doc_url,
        doc_meta,
        content_html,
        specs_html,
      ],
    );
    return res.status(201).json(rows[0]);
  } catch (e) {
    if (e.code === "23505") {
      return res.status(409).json({ error: "DUPLICATE_SLUG_OR_SKU" });
    }
    throw e;
  }
});
r.post("/categories", async (req, res) => {
  const {
    name,
    slug,
    parent_id = null,
    is_active = true,
    featured_only = false,
    sort_order = 0,
    description = null,
  } = req.body || {};
  if (!name || !slug)
    return res.status(400).json({ error: "NAME_SLUG_REQUIRED" });

  // path
  let path = `root/${slug}`;
  if (parent_id) {
    const { rows: pr } = await q("SELECT path FROM categories WHERE id=$1", [
      parent_id,
    ]);
    if (!pr[0]) return res.status(400).json({ error: "PARENT_NOT_FOUND" });
    path = `${pr[0].path}/${slug}`;
  }

  try {
    const { rows } = await q(
      `INSERT INTO categories(name,slug,parent_id,path,is_active,featured_only,sort_order,description)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [
        name,
        slug,
        parent_id,
        path,
        is_active,
        featured_only,
        sort_order,
        description,
      ],
    );
    return res.status(201).json(rows[0]);
  } catch (e) {
    if (e.code === "23505") {
      // unique_violation
      return res.status(409).json({ error: "DUPLICATE_SLUG" });
    }
    throw e;
  }
});

r.get("/products", async (req, res) => {
  /**
   * GET /admin/products — список с фильтрами
   * curl "http://localhost:8000/admin/products?q=mac&is_active=true&category_id=1" \
   *   -H "Authorization: Bearer <TOKEN>"
   */
  const { q: qq, category_id, is_active } = req.query;
  const params = [];
  let sql =
    "SELECT id, name, slug, sku, price, is_active, is_featured, category_id, primary_image_url, doc_url, docs, has_docs, created_at, updated_at FROM products WHERE 1=1";
  if (qq) {
    params.push(`%${qq}%`);
    sql += ` AND name ILIKE $${params.length}`;
  }
  if (category_id) {
    params.push(Number(category_id));
    sql += ` AND category_id = $${params.length}`;
  }
  if (is_active !== undefined) {
    params.push(is_active === "true");
    sql += ` AND is_active = $${params.length}`;
  }
  sql += " ORDER BY id ASC LIMIT 200";
  const { rows } = await q(sql, params);
  res.json(rows);
});

/** ================== ADMIN EXTENSIONS: FULL CRUD ================== */

/** GET /admin/products/:id — прочитать один товар */
/**
 * curl http://localhost:8000/admin/products/1 -H "Authorization: Bearer <TOKEN>"
 */
r.get("/products/:id", async (req, res) => {
  const { rows } = await q("SELECT * FROM products WHERE id=$1", [
    req.params.id,
  ]);
  if (!rows[0]) return res.status(404).json({ error: "NOT_FOUND" });
  res.json(rows[0]);
});

/** PUT /admin/products/:id — полный апдейт (замена полей) */
/**
 * curl -X PUT http://localhost:8000/admin/products/1 \
 *   -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
 *   -d '{"name":"MBP 14 2023","slug":"mbp-14-2023","price":210000,"category_id":1}'
 */
r.put("/products/:id", async (req, res) => {
  const id = Number(req.params.id);
  const {
    name,
    slug,
    sku = null,
    price,
    is_active = true,
    is_featured = false,
    category_id,
    primary_image_url = null,
    gallery = [],
    doc_url = null,
    doc_meta = null,
    content_html = null,
    specs_html = null,
  } = req.body || {};

  if (!id || !name || !slug || !Number.isInteger(price) || !category_id) {
    return res.status(400).json({
      error:
        "REQUIRED_FIELDS: id,path params; body: name, slug, price(int), category_id",
    });
  }

  const { rows } = await q(
    `UPDATE products SET
       name=$1, slug=$2, sku=$3, price=$4, is_active=$5, is_featured=$6, category_id=$7,
       primary_image_url=$8, gallery=$9, doc_url=$10, doc_meta=$11, content_html=$12, specs_html=$13,
       updated_at=NOW()
     WHERE id=$14
     RETURNING *`,
    [
      name,
      slug,
      sku,
      price,
      is_active,
      is_featured,
      category_id,
      primary_image_url,
      JSON.stringify(gallery),
      doc_url,
      doc_meta,
      content_html,
      specs_html,
      id,
    ],
  );
  if (!rows[0]) return res.status(404).json({ error: "NOT_FOUND" });
  res.json(rows[0]);
});

/** PATCH /admin/products/:id/doc — установить/обновить документ */
/**
 * curl -X PATCH http://localhost:8000/admin/products/1/doc \
 *   -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
 *   -d '{"doc_url":"https://.../manual.pdf","doc_meta":{"size":12345}}'
 */
r.patch("/products/:id/doc", async (req, res) => {
  const id = Number(req.params.id);
  const { doc_url = null, doc_meta = null } = req.body || {};
  const docs = doc_url
    ? [{ id: `legacy_${id}`, url: doc_url, ...(doc_meta || {}) }]
    : [];
  const { rows } = await q(
    `UPDATE products SET doc_url=$1, doc_meta=$2, docs=$3, has_docs = ($1 IS NOT NULL),
                         updated_at=NOW()
     WHERE id=$4
     RETURNING id, doc_url, doc_meta, docs, has_docs`,
    [doc_url, doc_meta, JSON.stringify(docs), id],
  );
  if (!rows[0]) return res.status(404).json({ error: "NOT_FOUND" });
  res.json(rows[0]);
});

/** DELETE /admin/products/:id/doc — очистить документ */
/**
 * curl -X DELETE http://localhost:8000/admin/products/1/doc \
 *   -H "Authorization: Bearer <TOKEN>"
 */
r.delete("/products/:id/doc", async (req, res) => {
  const id = Number(req.params.id);
  // достаём текущий URL, чтобы удалить файл
  const { rows: current } = await q(
    `SELECT doc_url, docs FROM products WHERE id=$1`,
    [id],
  );
  if (!current[0]) return res.status(404).json({ error: "NOT_FOUND" });

  // чистим поля
  const { rows } = await q(
    `UPDATE products SET doc_url=NULL, doc_meta=NULL, docs='[]'::jsonb, has_docs=false, updated_at=NOW()
     WHERE id=$1
     RETURNING id, doc_url, doc_meta, docs, has_docs`,
    [id],
  );

  // пробуем удалить файл, если он локальный (/uploads/…)
  const docs = Array.isArray(current[0].docs) ? current[0].docs : [];
  for (const doc of docs) removeUploadedFileByUrl(doc?.url);
  if (!docs.length) {
    removeUploadedFileByUrl(current[0].doc_url);
  }

  res.json(rows[0]);
});

// PATCH /admin/products/:id — частичный апдейт
r.patch("/products/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ error: "ID_REQUIRED" });

  // 1) берём старый продукт
  const { rows: oldRows } = await q(`SELECT * FROM products WHERE id=$1`, [id]);
  if (!oldRows[0]) return res.status(404).json({ error: "NOT_FOUND" });

  const oldP = oldRows[0];
  const body = req.body || {};

  // 2) подмешиваем новые поля поверх старых
  const name = body.name ?? oldP.name;
  const slug = body.slug ?? oldP.slug;
  const sku = body.sku ?? oldP.sku;
  const price = body.price ?? oldP.price;
  const is_active = body.is_active ?? oldP.is_active;
  const is_featured = body.is_featured ?? oldP.is_featured;
  const category_id = body.category_id ?? oldP.category_id;
  const primary_image_url = body.primary_image_url ?? oldP.primary_image_url;
  const gallery = body.gallery ?? oldP.gallery ?? [];
  const doc_url = body.doc_url ?? oldP.doc_url;
  const doc_meta = body.doc_meta ?? oldP.doc_meta;
  const content_html = body.content_html ?? oldP.content_html;
  const specs_html = body.specs_html ?? oldP.specs_html;

  if (!name || !slug || !Number.isInteger(price) || !category_id) {
    return res.status(400).json({
      error: "REQUIRED_FIELDS: name, slug, price(int), category_id",
    });
  }

  // 3) апдейтим
  const { rows } = await q(
    `UPDATE products SET
       name=$1, slug=$2, sku=$3, price=$4, is_active=$5, is_featured=$6, category_id=$7,
       primary_image_url=$8, gallery=$9, doc_url=$10, doc_meta=$11, content_html=$12, specs_html=$13,
       updated_at=NOW()
     WHERE id=$14
     RETURNING *`,
    [
      name,
      slug,
      sku,
      price,
      is_active,
      is_featured,
      category_id,
      primary_image_url,
      JSON.stringify(gallery),
      doc_url,
      doc_meta,
      content_html,
      specs_html,
      id,
    ],
  );

  res.json(rows[0]);
});

function removeUploadedFileByUrl(url) {
  if (!url?.startsWith("/uploads/")) return;

  const filePath = url.replace("/uploads", "/app/uploads");

  try {
    fs.unlinkSync(filePath);
  } catch (_) {
    // ignore
  }
}

function cleanupProductFiles(product) {
  const gallery = Array.isArray(product?.gallery) ? product.gallery : [];

  for (const image of gallery) {
    removeUploadedFileByUrl(image?.url);
  }

  const docs = Array.isArray(product?.docs) ? product.docs : [];
  for (const doc of docs) {
    removeUploadedFileByUrl(doc?.url);
  }
  // doc_url is retained for older records and API clients.
  removeUploadedFileByUrl(product?.doc_url);

  try {
    fs.rmSync(`/app/uploads/products/${product.id}`, {
      recursive: true,
      force: true,
    });
  } catch (_) {
    // ignore
  }
}

/** SOFT DELETE /admin/products/:id — деактивировать товар */
/**
 * curl -X DELETE http://localhost:8000/admin/products/1 \
 *   -H "Authorization: Bearer <TOKEN>"
 */
/** HARD DELETE /admin/products/:id — удалить товар вместе с файлами */
r.delete("/products/:id", async (req, res) => {
  const id = Number(req.params.id);

  const { rows: current } = await q(
    `SELECT id, gallery, doc_url, docs
     FROM products
     WHERE id=$1`,
    [id],
  );

  const product = current[0];
  if (!product) return res.status(404).json({ error: "NOT_FOUND" });

  const { rowCount } = await q(`DELETE FROM products WHERE id=$1`, [id]);

  if (!rowCount) return res.status(404).json({ error: "NOT_FOUND" });

  cleanupProductFiles(product);

  res.json({
    ok: true,
    deleted_product_id: id,
    deleted_images: Array.isArray(product.gallery) ? product.gallery.length : 0,
    deleted_docs: Array.isArray(product.docs)
      ? product.docs.length
      : Number(Boolean(product.doc_url)),
  });
});

/** ---------- MEDIA LIBRARY (standalone image metadata) ---------- */
/** POST /admin/media-library — загрузить фото и создать запись
 *  multipart/form-data: file (обязательно), name (обязательно)
 *  Пример:
 *  curl -X POST http://localhost:8000/admin/media-library \
 *    -H "Authorization: Bearer <TOKEN>" \
 *    -F file=@./image.jpg \
 *    -F name="Баннер главной страницы"
 */
r.post(
  "/media-library",
  uploadToMediaLibrary().single("file"),
  async (req, res) => {
    const name = (req.body?.name || "").trim();
    if (!name) return res.status(400).json({ error: "NAME_REQUIRED" });
    if (!req.file) return res.status(400).json({ error: "FILE_REQUIRED" });

    const url = `/uploads/media-library/${req.file.filename}`;

    const { rows } = await q(
      `INSERT INTO media_library(name, url)
       VALUES($1, $2)
       RETURNING id, name, url, created_at, updated_at`,
      [name, url],
    );
    res.status(201).json(rows[0]);
  },
);

r.get("/media-library", async (_req, res) => {
  const { rows } = await q(
    `SELECT id, name, url, created_at, updated_at
     FROM media_library
     ORDER BY id ASC`,
  );
  res.json(rows);
});

r.get("/media-library/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ error: "ID_REQUIRED" });
  const { rows } = await q(
    `SELECT id, name, url, created_at, updated_at
     FROM media_library
     WHERE id=$1`,
    [id],
  );
  if (!rows[0]) return res.status(404).json({ error: "NOT_FOUND" });
  res.json(rows[0]);
});

/** PATCH /admin/media-library/:id — обновить только имя
 *  Пример:
 *  curl -X PATCH http://localhost:8000/admin/media-library/1 \
 *    -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
 *    -d '{"name":"Новое название"}'
 */
r.patch("/media-library/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ error: "ID_REQUIRED" });
  const name = (req.body?.name || "").trim();
  if (!name) return res.status(400).json({ error: "NAME_REQUIRED" });

  const { rows } = await q(
    `UPDATE media_library
       SET name=$1, updated_at=NOW()
     WHERE id=$2
     RETURNING id, name, url, created_at, updated_at`,
    [name, id],
  );
  if (!rows[0]) return res.status(404).json({ error: "NOT_FOUND" });
  res.json(rows[0]);
});

/** DELETE /admin/media-library/:id — удалить запись и файл
 *  Пример:
 *  curl -X DELETE http://localhost:8000/admin/media-library/1 \
 *    -H "Authorization: Bearer <TOKEN>"
 */
r.delete("/media-library/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ error: "ID_REQUIRED" });

  // Получаем URL перед удалением
  const { rows } = await q(`SELECT url FROM media_library WHERE id=$1`, [id]);
  if (!rows[0]) return res.status(404).json({ error: "NOT_FOUND" });

  const url = rows[0].url;
  // Удаляем из БД
  const { rowCount } = await q(`DELETE FROM media_library WHERE id=$1`, [id]);
  if (!rowCount) return res.status(404).json({ error: "NOT_FOUND" });

  // Пытаемся удалить файл (best-effort)
  if (url && url.startsWith("/uploads/")) {
    try {
      const filePath = path.join("/app", url);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch (e) {
      console.warn("Failed to delete media file:", url, e);
    }
  }

  res.json({ ok: true });
});

/** --------- Категории: чтение/обновление/удаление ---------- */

/** GET /admin/categories/:id */
/**
 * curl http://localhost:8000/admin/categories/1 -H "Authorization: Bearer <TOKEN>"
 */
r.get("/categories/:id", async (req, res) => {
  const { rows } = await q("SELECT * FROM categories WHERE id=$1", [
    req.params.id,
  ]);
  if (!rows[0]) return res.status(404).json({ error: "NOT_FOUND" });
  res.json(rows[0]);
});

/** PUT /admin/categories/:id — полная правка
 *  NB: если меняем slug или parent — переезжает path, и мы обновляем поддерево
 */
/**
 * curl -X PUT http://localhost:8000/admin/categories/1 \
 *   -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
 *   -d '{"name":"Ноутбуки","slug":"notebooks","parent_id":null,"sort_order":5}'
 */
r.put("/categories/:id", async (req, res) => {
  const id = Number(req.params.id);
  const body = req.body || {};

  // 1) получаем старую категорию целиком
  const { rows: oldRows } = await q(
    "SELECT id, name, slug, parent_id, path, is_active, featured_only, sort_order, description FROM categories WHERE id=$1",
    [id],
  );
  if (!oldRows[0]) return res.status(404).json({ error: "NOT_FOUND" });

  const oldCat = oldRows[0];

  // 2) подставляем старые значения, если не пришли новые
  const name = body.name ?? oldCat.name;
  const slug = body.slug ?? oldCat.slug;
  const parent_id = body.parent_id ?? oldCat.parent_id ?? null;
  const is_active = body.is_active ?? oldCat.is_active;
  const featured_only = body.featured_only ?? oldCat.featured_only;
  const sort_order = body.sort_order ?? oldCat.sort_order;
  const description = body.description ?? oldCat.description ?? null;

  if (!name || !slug)
    return res.status(400).json({ error: "NAME_SLUG_REQUIRED" });

  // 3) если slug меняется — проверяем уникальность вручную
  if (slug !== oldCat.slug) {
    const { rows: slugRows } = await q(
      "SELECT id FROM categories WHERE slug=$1 AND id<>$2",
      [slug, id],
    );
    if (slugRows[0])
      return res.status(409).json({ error: "SLUG_ALREADY_EXISTS" });
  }

  // 4) считаем новый path
  let newPath = `root/${slug}`;
  const hasParent = parent_id !== null && parent_id !== undefined;
  if (hasParent) {
    const { rows: pr } = await q("SELECT path FROM categories WHERE id=$1", [
      parent_id,
    ]);
    if (!pr[0]) return res.status(400).json({ error: "PARENT_NOT_FOUND" });
    newPath = `${pr[0].path}/${slug}`;
  }

  // 5) апдейт
  const { rows: upd } = await q(
    `UPDATE categories
       SET name=$1, slug=$2, parent_id=$3, path=$4,
           is_active=$5, featured_only=$6, sort_order=$7,
           description=$8,
           updated_at=NOW()
     WHERE id=$9
     RETURNING *`,
    [
      name,
      slug,
      parent_id,
      newPath,
      is_active,
      featured_only,
      sort_order,
      description,
      id,
    ],
  );

  // 6) если изменился path — обновляем поддерево
  if (oldCat.path !== newPath) {
    await q(
      `UPDATE categories
         SET path = regexp_replace(path, '^' || $1, $2), updated_at=NOW()
       WHERE path = $1 OR path LIKE $1 || '/%'`,
      [oldCat.path, newPath],
    );
  }

  res.json(upd[0]);
});

/** DELETE /admin/categories/:id
 *  force=true => жёстко удалить категорию, всё её поддерево,
 *  все товары в этом поддереве и их файлы
 */
r.delete("/categories/:id", async (req, res) => {
  const id = Number(req.params.id);
  const forceDelete = String(req.query.force || "").toLowerCase() === "true";

  const { rows: categoryRows } = await q(
    `SELECT id, slug, path
     FROM categories
     WHERE id=$1`,
    [id],
  );

  const category = categoryRows[0];
  if (!category) {
    return res.status(404).json({ error: "NOT_FOUND" });
  }

  // Вся ветка: сама категория + все потомки
  const { rows: subtreeCategories } = await q(
    `SELECT id, path
     FROM categories
     WHERE path = $1 OR path LIKE $1 || '/%'
     ORDER BY length(path) DESC, id DESC`,
    [category.path],
  );

  const categoryIds = subtreeCategories.map((c) => c.id);

  // Все товары во всей ветке
  const { rows: products } = await q(
    `SELECT id, gallery, doc_url
     FROM products
     WHERE category_id = ANY($1::int[])
     ORDER BY id ASC`,
    [categoryIds],
  );

  const directChildrenCount = Math.max(0, subtreeCategories.length - 1);

  // Без force не даём удалять, если есть дети или товары
  if (!forceDelete) {
    if (directChildrenCount > 0) {
      return res.status(400).json({
        error: "HAS_CHILDREN",
        child_count: directChildrenCount,
        requires_confirmation: true,
      });
    }

    if (products.length > 0) {
      return res.status(400).json({
        error: "HAS_PRODUCTS",
        product_count: products.length,
        requires_confirmation: true,
      });
    }
  }

  // Удаляем товары во всей ветке
  if (products.length > 0) {
    await q(
      `DELETE FROM products
       WHERE category_id = ANY($1::int[])`,
      [categoryIds],
    );
  }

  // Удаляем категории снизу вверх
  const { rowCount: deletedCategories } = await q(
    `DELETE FROM categories
     WHERE id = ANY($1::int[])`,
    [categoryIds],
  );

  // Чистим файлы товаров
  for (const product of products) {
    cleanupProductFiles(product);
  }

  res.json({
    ok: true,
    deleted_categories: deletedCategories,
    deleted_products: products.length,
    forced: forceDelete,
  });
});

/** ------------- IMAGES for PRODUCT ------------- */

// утилита — сгенерить imageId (чтобы не зависеть от URL)
function genImageId() {
  return (
    "img_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  );
}

/** GET /admin/products/:id/images — получить список фотографий товара
 *  Пример:
 *  curl http://localhost:8000/admin/products/1/images \
 *    -H "Authorization: Bearer <TOKEN>"
 */
r.get("/products/:id/images", async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ error: "ID_REQUIRED" });

  const { rows } = await q(
    "SELECT gallery, primary_image_url FROM products WHERE id=$1",
    [id],
  );
  if (!rows[0]) return res.status(404).json({ error: "PRODUCT_NOT_FOUND" });

  const gallery = rows[0].gallery || [];
  const primaryImageUrl = rows[0].primary_image_url;

  // Добавляем флаг is_primary к каждой фотографии
  const images = gallery.map((img) => ({
    ...img,
    is_primary: img.url === primaryImageUrl,
  }));

  res.json({
    product_id: id,
    primary_image_url: primaryImageUrl,
    images,
    total: images.length,
  });
});

/** POST /admin/products/:id/images — загрузить фото и добавить в gallery */
/**
 * curl -X POST http://localhost:8000/admin/products/1/images \
 *   -H "Authorization: Bearer <TOKEN>" \
 *   -F file=@./image.jpg
 */
r.post(
  "/products/:id/images",
  uploadToProduct().single("file"),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!req.file) return res.status(400).json({ error: "FILE_REQUIRED" });

    // проверим, что товар существует
    const { rows: prod } = await q(
      "SELECT id, primary_image_url FROM products WHERE id=$1",
      [id],
    );
    if (!prod[0]) {
      try {
        fs.unlinkSync(req.file.path);
      } catch (_) {}
      return res.status(404).json({ error: "PRODUCT_NOT_FOUND" });
    }

    const rel = `/uploads/products/${id}/${req.file.filename}`;
    const url = `${rel}`;

    const imageItem = {
      id: genImageId(),
      url,
      alt: req.body?.alt || "",
      sort: Number(req.body?.sort || 0),
      mime: req.file.mimetype,
      size: req.file.size,
      filename: req.file.originalname,
    };

    // append в JSONB
    const { rows: updated } = await q(
      `UPDATE products
       SET gallery = COALESCE(gallery, '[]'::jsonb) || $1::jsonb,
           updated_at = NOW()
     WHERE id=$2
     RETURNING id, gallery, primary_image_url`,
      [JSON.stringify([imageItem]), id],
    );

    // если нет primary — поставим только что загруженную
    if (!updated[0].primary_image_url) {
      await q(`UPDATE products SET primary_image_url=$1 WHERE id=$2`, [
        url,
        id,
      ]);
    }

    return res.status(201).json({ image: imageItem });
  },
);

/** PATCH /admin/products/:id/images/:imageId/primary — сделать фото главным */
/**
 * curl -X PATCH http://localhost:8000/admin/products/1/images/img_abcd/primary \
 *   -H "Authorization: Bearer <TOKEN>"
 */
r.patch("/products/:id/images/:imageId/primary", async (req, res) => {
  const id = Number(req.params.id);
  const imageId = String(req.params.imageId);

  const { rows } = await q("SELECT gallery FROM products WHERE id=$1", [id]);
  if (!rows[0]) return res.status(404).json({ error: "PRODUCT_NOT_FOUND" });
  const gallery = rows[0].gallery || [];

  const img = gallery.find((g) => g.id === imageId);
  if (!img) return res.status(404).json({ error: "IMAGE_NOT_FOUND" });

  await q(
    `UPDATE products SET primary_image_url=$1, updated_at=NOW() WHERE id=$2`,
    [img.url, id],
  );
  res.json({ primary_image_url: img.url });
});

/** DELETE /admin/products/:id/images/:imageId — удалить фото из галереи */
/**
 * curl -X DELETE http://localhost:8000/admin/products/1/images/img_abcd \
 *   -H "Authorization: Bearer <TOKEN>"
 */
r.delete("/products/:id/images/:imageId", async (req, res) => {
  const id = Number(req.params.id);
  const imageId = String(req.params.imageId);

  const { rows } = await q(
    "SELECT gallery, primary_image_url FROM products WHERE id=$1",
    [id],
  );
  if (!rows[0]) return res.status(404).json({ error: "PRODUCT_NOT_FOUND" });

  const gallery = rows[0].gallery || [];
  const idx = gallery.findIndex((g) => g.id === imageId);
  if (idx === -1) return res.status(404).json({ error: "IMAGE_NOT_FOUND" });

  const [removed] = gallery.splice(idx, 1);

  let newPrimary = rows[0].primary_image_url;
  if (removed.url === newPrimary) {
    newPrimary = gallery[0]?.url || null;
  }

  await q(
    `UPDATE products
       SET gallery=$1::jsonb,
           primary_image_url=$2,
           updated_at=NOW()
     WHERE id=$3`,
    [JSON.stringify(gallery), newPrimary, id],
  );

  // Попробуем удалить файл с диска (best effort)
  if (removed.url?.startsWith("/uploads/")) {
    const filePath = removed.url.replace("/uploads", "/app/uploads");
    try {
      fs.unlinkSync(filePath);
    } catch (_) {
      // ignore
    }
  }

  res.json({ ok: true, primary_image_url: newPrimary });
});

/** ------------- PDF DOCUMENTS for PRODUCT ------------- */
/** GET /admin/products/:id/docs — list attached PDF documents */
r.get("/products/:id/docs", async (req, res) => {
  const id = Number(req.params.id);
  const { rows } = await q(
    "SELECT id, docs, has_docs FROM products WHERE id=$1",
    [id],
  );
  if (!rows[0]) return res.status(404).json({ error: "PRODUCT_NOT_FOUND" });
  res.json({ product_id: rows[0].id, docs: rows[0].docs || [], has_docs: rows[0].has_docs });
});

/**
 * POST /admin/products/:id/docs — append one or more PDFs.
 * Accepts either file (one file) or files (up to 20 files).
 */
r.post(
  "/products/:id/docs",
  uploadToProduct().fields([
    { name: "file", maxCount: 1 },
    { name: "files", maxCount: 20 },
  ]),
  async (req, res) => {
    const id = Number(req.params.id);
    const files = Object.values(req.files || {}).flat();
    if (!files.length) return res.status(400).json({ error: "FILE_REQUIRED" });

    const invalid = files.find(
      (file) =>
        file.mimetype !== "application/pdf" &&
        !file.originalname.toLowerCase().endsWith(".pdf"),
    );
    if (invalid) {
      for (const file of files) removeUploadedFileByUrl(`/uploads/products/${id}/${file.filename}`);
      return res.status(400).json({ error: "PDF_REQUIRED" });
    }

    const { rows: productRows } = await q(
      "SELECT id, docs FROM products WHERE id=$1",
      [id],
    );
    if (!productRows[0]) {
      for (const file of files) removeUploadedFileByUrl(`/uploads/products/${id}/${file.filename}`);
      return res.status(404).json({ error: "PRODUCT_NOT_FOUND" });
    }

    const newDocs = files.map((file) => ({
      id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
      url: `/uploads/products/${id}/${file.filename}`,
      filename: file.originalname,
      mime: file.mimetype,
      size: file.size,
    }));
    const allDocs = [...(productRows[0].docs || []), ...newDocs];
    const primary = allDocs[0];
    const { rows } = await q(
      `UPDATE products
       SET docs=$1, doc_url=$2, doc_meta=$3, has_docs=TRUE, updated_at=NOW()
       WHERE id=$4
       RETURNING id, docs, doc_url, doc_meta, has_docs`,
      [JSON.stringify(allDocs), primary.url, primary, id],
    );
    res.status(201).json(rows[0]);
  },
);

/** DELETE /admin/products/:id/docs/:docId — remove one PDF */
r.delete("/products/:id/docs/:docId", async (req, res) => {
  const id = Number(req.params.id);
  const { rows: current } = await q(
    "SELECT docs FROM products WHERE id=$1",
    [id],
  );
  if (!current[0]) return res.status(404).json({ error: "PRODUCT_NOT_FOUND" });

  const docs = current[0].docs || [];
  const removed = docs.find((doc) => doc.id === req.params.docId);
  if (!removed) return res.status(404).json({ error: "DOC_NOT_FOUND" });

  const remaining = docs.filter((doc) => doc.id !== req.params.docId);
  const primary = remaining[0] || null;
  const { rows } = await q(
    `UPDATE products
     SET docs=$1, doc_url=$2, doc_meta=$3, has_docs=$4, updated_at=NOW()
     WHERE id=$5
     RETURNING id, docs, doc_url, doc_meta, has_docs`,
    [JSON.stringify(remaining), primary?.url || null, primary, remaining.length > 0, id],
  );
  removeUploadedFileByUrl(removed.url);
  res.json(rows[0]);
});

/** ------------- LEGACY SINGLE PDF API ------------- */
/** POST /admin/products/:id/doc (multipart) — upload and set doc */
/**
 * curl -X POST http://localhost:8000/admin/products/1/doc \
 *   -H "Authorization: Bearer <TOKEN>" \
 *   -F file=@./manual.pdf
 */
r.post(
  "/products/:id/doc",
  uploadToProduct().single("file"),
  async (req, res) => {
    const id = Number(req.params.id);
    if (!req.file) return res.status(400).json({ error: "FILE_REQUIRED" });

    // Validate PDF mimetype; if invalid, remove saved file and error
    if (
      !(
        req.file.mimetype === "application/pdf" ||
        req.file.originalname.toLowerCase().endsWith(".pdf")
      )
    ) {
      try {
        fs.unlinkSync(req.file.path);
      } catch (_) {}
      return res.status(400).json({ error: "PDF_REQUIRED" });
    }

    // The legacy route preserves its replacement semantics: one uploaded file
    // replaces the document list. New clients should use /docs to append files.
    const { rows: prod } = await q(
      "SELECT id, docs, doc_url FROM products WHERE id=$1",
      [id],
    );
    if (!prod[0]) return res.status(404).json({ error: "PRODUCT_NOT_FOUND" });

    const rel = `/uploads/products/${id}/${req.file.filename}`;
    const url = `${rel}`;

    const meta = {
      id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
      url,
      filename: req.file.originalname,
      mime: req.file.mimetype,
      size: req.file.size,
    };

    const { rows } = await q(
      `UPDATE products SET doc_url=$1, doc_meta=$2, docs=$3, has_docs = TRUE, updated_at=NOW()
     WHERE id=$4
     RETURNING id, doc_url, doc_meta, docs, has_docs`,
      [url, meta, JSON.stringify([meta]), id],
    );
    for (const doc of prod[0].docs || []) removeUploadedFileByUrl(doc?.url);
    if (!prod[0].docs?.length) removeUploadedFileByUrl(prod[0].doc_url);
    res.status(201).json(rows[0]);
  },
);

/** ---------- ORDERS ---------- */
/** GET /admin/orders — список заказов
 *  Параметры:
 *   - status: фильтр по статусу
 *   - page, limit: пагинация
 *   - sort: created_at_asc | created_at_desc (по умолчанию created_at_desc)
 *  Пример:
 *  curl "http://localhost:8000/admin/orders?status=new&page=1&limit=20" \
 *    -H "Authorization: Bearer <TOKEN>"
 */
r.get("/orders", async (req, res) => {
  const status = (req.query.status || "").trim();
  const page = Math.max(1, parseInt(req.query.page || "1", 10));
  const limit = Math.min(
    100,
    Math.max(1, parseInt(req.query.limit || "20", 10)),
  );
  const offset = (page - 1) * limit;

  const sortKey = (req.query.sort || "created_at_desc").toLowerCase();
  const sortMap = {
    created_at_asc: "created_at ASC",
    created_at_desc: "created_at DESC",
  };
  const orderBy = sortMap[sortKey] || sortMap.created_at_asc;

  let sql = `SELECT id, created_at, customer_name, email, phone, comment, address, total_amount, status, shipped_items
             FROM orders WHERE 1=1`;
  const params = [];

  if (status) {
    params.push(status);
    sql += ` AND status = $${params.length}`;
  }

  sql += ` ORDER BY ${orderBy} LIMIT $${params.length + 1} OFFSET $${
    params.length + 2
  }`;
  params.push(limit, offset);

  const { rows: orders } = await q(sql, params);

  // Count total
  let countSql = `SELECT COUNT(*)::int AS cnt FROM orders WHERE 1=1`;
  const countParams = [];
  if (status) {
    countParams.push(status);
    countSql += ` AND status = $1`;
  }
  const { rows: cntRows } = await q(countSql, countParams);
  const total = cntRows[0]?.cnt || 0;

  res.json({
    orders,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  });
});

/** GET /admin/orders/:id — получить заказ с товарами
 *  Пример:
 *  curl http://localhost:8000/admin/orders/123e4567-e89b-12d3-a456-426614174000 \
 *    -H "Authorization: Bearer <TOKEN>"
 */
r.get("/orders/:id", async (req, res) => {
  const orderId = req.params.id;

  // Заказ
  const { rows: orderRows } = await q(
    `SELECT id, created_at, customer_name, email, phone, comment, address, total_amount, status, idempotency_key, shipped_items
     FROM orders WHERE id=$1`,
    [orderId],
  );
  if (!orderRows[0]) return res.status(404).json({ error: "NOT_FOUND" });

  const order = orderRows[0];

  // Товары заказа
  const { rows: items } = await q(
    `SELECT oi.id, oi.product_id, oi.qty, oi.price_at_purchase,
            p.name AS product_name, p.slug AS product_slug, p.primary_image_url
     FROM order_items oi
     LEFT JOIN products p ON p.id = oi.product_id
     WHERE oi.order_id=$1
     ORDER BY oi.id`,
    [orderId],
  );

  res.json({
    ...order,
    items,
  });
});

/** PATCH /admin/orders/:id/shipped — обновить список отправленных товаров
 *  Body: { shipped_items: [1, 2, 3] } — массив ID из order_items
 *  Пример:
 *  curl -X PATCH http://localhost:8000/admin/orders/123e4567-e89b-12d3-a456-426614174000/shipped \
 *    -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
 *    -d '{"shipped_items":[1,2,3]}'
 */
r.patch("/orders/:id/shipped", async (req, res) => {
  const orderId = req.params.id;
  const { shipped_items } = req.body || {};

  if (!Array.isArray(shipped_items)) {
    return res.status(400).json({ error: "SHIPPED_ITEMS_MUST_BE_ARRAY" });
  }

  // Проверяем, что заказ существует
  const { rows: orderRows } = await q(`SELECT id FROM orders WHERE id=$1`, [
    orderId,
  ]);
  if (!orderRows[0]) return res.status(404).json({ error: "NOT_FOUND" });

  // Валидируем, что все shipped_items существуют в order_items этого заказа
  if (shipped_items.length > 0) {
    const itemIds = shipped_items.map((id) => Number(id)).filter(Boolean);
    const { rows: validItems } = await q(
      `SELECT id FROM order_items WHERE order_id=$1 AND id = ANY($2::int[])`,
      [orderId, itemIds],
    );
    if (validItems.length !== itemIds.length) {
      return res.status(400).json({ error: "INVALID_ORDER_ITEM_IDS" });
    }
  }

  // Обновляем
  const { rows } = await q(
    `UPDATE orders
       SET shipped_items=$1
     WHERE id=$2
     RETURNING id, shipped_items`,
    [JSON.stringify(shipped_items), orderId],
  );

  res.json(rows[0]);
});

/** Admin tool: rebuild all category counts */
/**
 * curl -X POST http://localhost:8000/admin/tools/recalc-counts \
 *   -H "Authorization: Bearer <TOKEN>"
 */
r.post("/tools/recalc-counts", async (req, res) => {
  await q("SELECT recalc_desc_product_counts()");
  res.json({ ok: true });
});

export default r;
