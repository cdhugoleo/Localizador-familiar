# Especificação de Segurança — Ponto Familiar

## 1. Invariantes de Dados

1. **Isolamento de PII**: O perfil privado `/users/{userId}` contém `email` e só pode ser lido, criado ou atualizado pelo próprio proprietário (`request.auth.uid == userId`). Nenhuma listagem global de usuários é permitida.
2. **Acesso Restrito ao Círculo Familiar**: Nenhum usuário autenticado fora de `circles/{circleId}.memberUids` pode ler ou gravar dispositivos (`members`), zonas seguras (`safeZones`) ou histórico (`checkIns`) de um círculo.
3. **Entrada por Código de Convite Verificado**: Um usuário só pode ingressar em um círculo existente apresentando o código exato de 6 caracteres (`joinedWithCode == existing().inviteCode`) validado atomicamente em lote (`getAfter()`).
4. **Integridade de Identidade do Aparelho**: Um usuário não pode criar um dispositivo declarando `ownerUid != request.auth.uid` nem alterar a localização de dispositivos pertencentes a outro `ownerUid`.
5. **Consentimento Revogável e Campos Imutáveis**: `ownerId`, `ownerUid`, `createdAt`, `circleId` e `deviceId` são imutáveis após a criação. Timestamps de criação/atualização exigem `request.time`.
6. **Limites Volumétricos e de Array**: Todas as strings possuem limites explícitos de `.size()`; `memberUids` é limitado a 15 UIDs, `deviceIds` e `safeZoneIds` a 20 IDs.

## 2. Os 12 Payloads Maliciosos ("Dirty Dozen")

1. **Spoofing de UID em Usuário**: Criar `/users/outroUid` autenticado como `attackerUid`. -> `PERMISSION_DENIED`.
2. **Shadow Field em Perfil**: Criar `/users/attackerUid` com campo extra `isAdmin: true`. -> `PERMISSION_DENIED`.
3. **Leitura de PII Alheia**: `get` em `/users/victimUid` autenticado como `attackerUid`. -> `PERMISSION_DENIED`.
4. **Listagem Global de Círculos (Scraping)**: `list` em `/circles` sem filtro ou tentando listar todos os círculos. -> `PERMISSION_DENIED`.
5. **Ingresso sem Código de Convite**: Atualizar `/circles/circle1` adicionando `attackerUid` a `memberUids` sem `joinedWithCode == inviteCode`. -> `PERMISSION_DENIED`.
6. **Spoofing de Proprietário de Dispositivo**: Criar `/circles/circle1/members/dev1` com `ownerUid: "victimUid"`. -> `PERMISSION_DENIED`.
7. **Atualização Cruzada de Localização**: Autenticado como `memberB`, tentar alterar `lat`/`lng` do dispositivo de `memberA`. -> `PERMISSION_DENIED`.
8. **Envenenamento de ID (ID Poisoning)**: Criar documento com ID > 128 chars ou caracteres inválidos (`../../hack`). -> `PERMISSION_DENIED`.
9. **Timestamp Forjado**: Criar ou atualizar dispositivo com `updatedAt` diferente de `request.time`. -> `PERMISSION_DENIED`.
10. **Exaustão de Array (Unbounded Array)**: Inserir 16+ UIDs em `memberUids` ou elemento não-string. -> `PERMISSION_DENIED`.
11. **Coordenadas Inválidas**: Gravar dispositivo com `lat: 190` ou `batteryLevel: 500`. -> `PERMISSION_DENIED`.
12. **Listagem Insegura de Check-ins**: `list` em `/circles/circle1/checkIns` sem `where('circleMemberUids', 'array-contains', uid)` por usuário externo. -> `PERMISSION_DENIED`.
