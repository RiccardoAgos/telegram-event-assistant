ALTER TABLE sessions ADD COLUMN title TEXT;

-- Le sessioni già presenti sono dati di prova senza un titolo originale.
UPDATE sessions SET title = 'Evento precedente (senza titolo)';

ALTER TABLE sessions
  ALTER COLUMN title SET NOT NULL,
  ADD CONSTRAINT sessions_title_check
    CHECK (title ~ '[^[:space:]]');
