-- Several PDF documents may be attached to a product.
-- The legacy doc_url/doc_meta columns stay intact for old API clients.
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS docs JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Expose an already attached legacy document through the new list as well.
UPDATE products
SET docs = jsonb_build_array(
  jsonb_strip_nulls(
    jsonb_build_object(
      'id', 'legacy-' || id,
      'url', doc_url,
      'filename', doc_meta ->> 'filename',
      'mime', doc_meta ->> 'mime',
      'size', doc_meta -> 'size'
    ) || COALESCE(doc_meta, '{}'::jsonb)
  )
)
WHERE doc_url IS NOT NULL AND jsonb_array_length(docs) = 0;
