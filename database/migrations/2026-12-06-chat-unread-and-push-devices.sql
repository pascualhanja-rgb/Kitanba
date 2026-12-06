-- ============================================================================
-- Chat: resumo da última mensagem + contadores de não lidas por participante
-- (a conversa tem exatamente 2 participantes: cliente e loja)
-- ============================================================================
ALTER TABLE chat_rooms
    ADD COLUMN IF NOT EXISTS last_message_text TEXT,
    ADD COLUMN IF NOT EXISTS last_message_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_sender_id UUID,
    ADD COLUMN IF NOT EXISTS customer_unread_count INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS store_unread_count INT NOT NULL DEFAULT 0;

-- Backfill do resumo a partir da última mensagem já existente em cada sala
UPDATE chat_rooms r
SET last_message_text = m.content,
    last_message_at = m.created_at,
    last_sender_id = m.sender_id
FROM (
    SELECT DISTINCT ON (room_id) room_id, content, created_at, sender_id
    FROM messages
    WHERE room_id IS NOT NULL
    ORDER BY room_id, created_at DESC
) m
WHERE m.room_id = r.id
  AND r.last_message_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_chat_rooms_store_last_message
    ON chat_rooms(store_id, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_rooms_customer_last_message
    ON chat_rooms(customer_id, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_rooms_store_unread
    ON chat_rooms(store_id, store_unread_count);
CREATE INDEX IF NOT EXISTS idx_chat_rooms_customer_unread
    ON chat_rooms(customer_id, customer_unread_count);

-- ============================================================================
-- Pedidos: controlo de "visto" pela loja (badge de novos pedidos)
-- ============================================================================
ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS is_seen_by_store BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS seen_by_store_at TIMESTAMPTZ;

-- Pedidos já existentes não devem gerar badges retroativos após o deploy
UPDATE orders
SET is_seen_by_store = TRUE,
    seen_by_store_at = COALESCE(seen_by_store_at, created_at)
WHERE is_seen_by_store = FALSE;

CREATE INDEX IF NOT EXISTS idx_orders_store_unseen
    ON orders(store_id, is_seen_by_store);

-- ============================================================================
-- Push: tokens de dispositivo (Firebase Cloud Messaging)
-- ============================================================================
CREATE TABLE IF NOT EXISTS device_tokens (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE,
    platform VARCHAR(15) NOT NULL DEFAULT 'web'
        CHECK (platform IN ('web', 'android', 'ios')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_device_tokens_user_id ON device_tokens(user_id);
