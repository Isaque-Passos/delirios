-- Liga Row Level Security (RLS) em todas as tabelas do schema public.
--
-- No Supabase, toda tabela do schema public também fica acessível pela API REST
-- automática (PostgREST) usando a chave "anon", que não é secreta. Sem RLS, quem
-- tivesse a URL do projeto e essa chave poderia ler e alterar usuários, pedidos,
-- ingressos etc. direto pela API, sem passar pelo site.
--
-- O site acessa o banco pelo Prisma com o usuário dono das tabelas (postgres), que
-- ignora RLS. Por isso nenhuma policy é criada: o site continua funcionando e a API
-- pública fica sem acesso a nada. Em PostgreSQL comum (testes, local) isso é inofensivo.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.tablename);
  END LOOP;
END
$$;
