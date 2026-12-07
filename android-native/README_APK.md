# Como gerar e atualizar o APK do Segurança Familiar

A parte web do aplicativo já está integrada com a ponte nativa (`window.SegurancaFamiliarAndroid`), atualização de localização por GPS + Wi-Fi + rede móvel em segundo plano, alarme de socorro contínuo (`public/socorro-alarme.wav`), barras protetoras no topo e rodapé e atualizador direto dentro do aplicativo.

---

## Opção 1 (Mais rápida): Gerar o APK direto pelo GitHub Actions (sem Android Studio)

Este projeto já inclui o fluxo automático em `.github/workflows/build-apk.yml` e o script `scripts/prepare-android-apk.mjs`.

1. **Enviar este projeto para um repositório público no seu GitHub**
   - No AI Studio, clique no ícone do GitHub (**Save to GitHub / Exportar para GitHub**) e crie ou atualize seu repositório (ex.: `seguranca-familiar`).
   - *Importante para a atualização automática no celular:* mantenha o repositório **Público** no GitHub para que os celulares da família consigam baixar os pacotes da Release `latest-apk` com 1 toque em **Conta → Atualizar aplicativo**.
2. **(Opcional) Mapa do Google dentro do APK**
   - No GitHub, abra seu repositório → **Settings → Secrets and variables → Actions → New repository secret**.
   - Crie o segredo `VITE_GOOGLE_MAPS_API_KEY` com sua chave do Google Maps (se não criar, o APK ainda compila normalmente, mas o mapa pode usar a cota padrão/limitada).
3. **Acompanhar e baixar o APK**
   - No seu repositório no GitHub, clique na aba **Actions**.
   - Clique no workflow **Gerar APK Android** (ele já inicia automaticamente após o envio; se quiser rodar manualmente, clique em **Run workflow**).
   - Aguarde cerca de 3 a 5 minutos até ficar verde (`✓`).
   - Você pode baixar `SegurancaFamiliar.apk` diretamente pela aba **Releases** (`latest-apk`) ou nos **Artifacts** (`SegurancaFamiliar-APK`) ao final da execução.

---

## Atualização sem reinstalar nos celulares da família

Depois de instalar a versão com o atualizador integrado (Nativo v2+):

- Quando você fizer novas alterações na interface ou funções do app e enviar para o GitHub, o workflow atualiza automaticamente a release `latest-apk`.
- Nos outros celulares, basta abrir **Conta → Atualizar aplicativo** e tocar em **Atualizar aplicativo** — a atualização web (`web-bundle.zip`) é baixada e aplicada na hora, sem precisar desinstalar ou baixar o APK manualmente.
- Se alguma atualização futura mudar código nativo do Android, o próprio botão já baixa o novo APK e abre a tela de confirmação do Android.

---

## Opção 2: Gerar no computador com Android Studio

```bash
npm install --legacy-peer-deps
npm run build
npm install --no-save --legacy-peer-deps @capacitor/core@^7.0.0 @capacitor/cli@^7.0.0 @capacitor/android@^7.0.0
node scripts/prepare-android-apk.mjs
npx cap open android
```

No Android Studio:
1. Aguarde o Gradle sincronizar.
2. Vá em **Build → Build Bundle(s) / APK(s) → Build APK(s)**.

---

## Permissões importantes após instalar o APK no celular

1. Aceite **Localização → "Permitir o tempo todo"**.
2. Aceite **Notificações**.
3. Aceite **Ignorar otimização de bateria** (para o Android não encerrar o rastreamento e o alarme quando a tela estiver bloqueada).
