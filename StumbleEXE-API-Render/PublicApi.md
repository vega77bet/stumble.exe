# Publicar a API do Stumble EXE

1. Extraia o pacote de publicação em um repositório Git privado. A raiz deve conter `render.yaml` e `Services/Backend`.
2. No Render, abra **New → Blueprint** e selecione esse repositório.
3. Preencha `mongoUri` com a conexão de um MongoDB dedicado à API. Crie um usuário de banco com leitura e escrita apenas em `stumbleexe_public`. Preencha `LeagueSalt` com 32 caracteres hexadecimais aleatórios gerados localmente. Guarde os dois valores no painel do Render.
4. Aplique o Blueprint. Quando `/health` retornar HTTP 200, copie o endereço HTTPS do serviço, como `https://stumble-exe-api.onrender.com`.

Para configurar o cliente, use esse endereço no campo `AuthUrl` de `ServerConfig.json`. A API usa as credenciais de instalação existentes do executável para criar ou recuperar uma conta no banco publicado. Dados do banco local ficam separados.

Rotas disponíveis incluem login, perfil, configuração do cliente e filtro de matchmaking. O perfil e o filtro exigem `Authorization: Bearer <accessToken>`. O filtro é apenas uma consulta. O serviço de partidas Photon e o Backbone de torneios exigem configuração e validação separadas.
