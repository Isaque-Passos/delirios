# Backup e Restauração do Banco e Mídias

## 1. O que deve entrar no backup
1. **Banco PostgreSQL (`atletica_delirio`)**: contém pedidos, ingressos, movimentações de estoque, pagamentos, reembolsos, entregas, chamados e auditoria.
2. **Diretório de uploads (`./uploads`)**: imagens cadastradas pelo painel administrativo.

---

## 2. Procedimento de Backup

### Via Docker Compose / Container PostgreSQL
```sh
mkdir -p backups
docker exec delirio-postgres pg_dump -U delirio -d atletica_delirio --format=custom --no-owner > backups/delirio_$(date +%Y%m%d_%H%M%S).dump
tar -czf backups/uploads_$(date +%Y%m%d_%H%M%S).tar.gz uploads/
```

### Recomendações operacionais
- Agendar `cron` diário (e antes de qualquer abertura de lote ou atualização de sistema).
- Manter cópia fora do servidor principal (ex.: bucket S3/Cloudflare R2 ou máquina segura da diretoria) com retenção mínima de 14 dias.
- Nunca armazenar backups sem proteção de acesso em diretórios públicos HTTP.

---

## 3. Procedimento de Restauração

1. Colocar a aplicação em manutenção (parar o processo Node/Next.js para evitar gravações concorrentes durante a restauração).
2. Restaurar o arquivo `.dump` em um banco PostgreSQL limpo ou existente:
   ```sh
   pg_restore --clean --if-exists --no-owner -U delirio -d atletica_delirio backups/delirio_YYYYMMDD_HHMMSS.dump
   ```
   (Ou via container: `cat backups/arquivo.dump | docker exec -i delirio-postgres pg_restore --clean --if-exists --no-owner -U delirio -d atletica_delirio`.)
3. Restaurar imagens enviadas:
   ```sh
   tar -xzf backups/uploads_YYYYMMDD_HHMMSS.tar.gz
   ```
4. Rodar `npx prisma migrate deploy` caso o backup seja anterior a alguma migration recente, validar acesso administrativo e religar a aplicação.
5. Testar periodicamente a restauração em banco de homologação para confirmar integridade do arquivo.
