# Downloads e integridade

Os arquivos executáveis, instaladores e pacotes compactados oficiais são publicados na área [Releases](https://github.com/Gui1Kk/SQLBackupAndFTP-AutoRunner/releases) do GitHub. Esta pasta documenta onde obter a versão recomendada e mantém apenas o arquivo histórico das compilações `2.1.0-RC` a `2.2.5`.

## Versão recomendada: 3.8.0 (Stable)

Baixe a versão atual em [Release v3.8.0](https://github.com/Gui1Kk/SQLBackupAndFTP-AutoRunner/releases/tag/v3.8.0) (ou sempre a mais recente em [Releases / latest](https://github.com/Gui1Kk/SQLBackupAndFTP-AutoRunner/releases/latest)):

- `SQLBackupAndFTP-AutoRunner-Setup-v3.8.0.exe` — instalador/atualizador para Windows x64 (`SHA-256: 9D42657B3815155BF446895F95BAFFAFB2C1F2225DCF082226F64DBCADED2031`);
- `SQLBackupAndFTP-AutoRunner-v3.8.0-x64.msi` — pacote para implantação corporativa (`SHA-256: 0000000000000000000000000000000000000000000000000000000000000000`);
- `SQLBackupAndFTP-AutoRunner-v3.8.0-Portable.zip` — pacote portátil (`SHA-256: BE05F86F8F1CE2B71DF4A496AE51EDF67A1872677450B0CA79DF61ADEB6F3794`);
- `SQLBackupAndFTP-AutoRunner-v3.8.0-Source.zip` — código-fonte empacotado e auditável (`SHA-256: 8AF9A60B66A00C2175F4070FD3719F7970FC8DB6AAD5A37D89F5B4AEDF731B45`);
- `SQLBackupAndFTP-AutoRunner-v3.8.0-ControlPlane.zip` — pacote pronto de deploy do Control Plane e da Central Web (`SHA-256: F90779155725E6E39627CE0F2B8E8F3103D83C06C84F5B0A617EEB146E0E2DAB`);
- `SHA256SUMS.txt` e arquivos `*.sha256.txt` — inventário criptográfico oficial publicado na [página da release v3.8.0](https://github.com/Gui1Kk/SQLBackupAndFTP-AutoRunner/releases/download/v3.8.0/SHA256SUMS.txt).

> [!IMPORTANT]
> Confira sempre o SHA-256 do artefato baixado com o arquivo [`SHA256SUMS.txt`](https://github.com/Gui1Kk/SQLBackupAndFTP-AutoRunner/releases/download/v3.8.0/SHA256SUMS.txt) publicado diretamente na release `v3.8.0` no GitHub Releases. Os artefatos da `v3.8.0` não possuem assinatura Authenticode.

## Histórico

| Versão | Situação |
|---|---|
| **3.8.0** | Versão recomendada (`Stable`) — publicada no [GitHub Releases](https://github.com/Gui1Kk/SQLBackupAndFTP-AutoRunner/releases/tag/v3.8.0) |
| 3.7.0 | Substituída pela 3.8.0 |
| 3.6.2 | Substituída pela 3.8.0 |
| 3.6.1 | Substituída pela 3.8.0 |
| 3.6.0 | Substituída pela 3.8.0 |
| 3.5.4 | Substituída pela 3.8.0 |
| 3.5.3 | Substituída pela 3.5.4 |
| 3.5.2 | Substituída pela 3.5.4 |
| 3.5.1 | Substituída pela 3.5.4 |
| 3.5.0 | Substituída pela 3.5.4 |
| 3.0.0 – 3.0.3 | Substituídas pela 3.5.4 |
| 2.2.5 | Legada (substituída) |
| 2.2.4 | Substituída pela 2.2.5 |
| 2.2.3 | Substituída pela 2.2.4 |
| 2.2.2 | Substituída pela 2.2.3 |
| 2.2.1 | Substituída pela 2.2.2 |
| 2.2.0 | Substituída pela 2.2.1 |
| 2.1.0 RC | Legada, não recomendada |

## Arquivo histórico de SHA-256 (`<= 2.2.5`)

Os checksums da versão `3.5.4` residem em [SHA256SUMS.txt](SHA256SUMS.txt) e nos anexos da release `v3.5.4` no GitHub Releases. Os hashes na tabela abaixo referem-se às compilações históricas preservadas (`<= 2.2.5`):

| Versão | Setup SHA-256 | Portable SHA-256 | Source SHA-256 |
|---|---|---|---|
| 2.2.5 | `698181548F6F05201C109D62711179EAE549368145FD974E71391C6E718F360C` | `E333255945A27C87B03D844AACE68071381E839F1D403E4AD90B53CC9F7DBD07` | `3D6C52F107E6F1291AD26A462403F97260DF3C70540B40DA5693EC55278B41D3` |
| 2.2.1 | `25F32312E183C17FCDED46319E205C41DEAA693E15194BCA91EF3D96B772AD88` | `2C0AD207D074E0C64E85629B01485E3E8E06914762AA4B5BA138F60B25E761D9` | `F0DE23AF579770710DC428C40031D7F8BFF2B4FA92618DE89313D19A32F3FBEB` |
| 2.2.0 | `8DDCD0E319AD31DEE9F6A688BEBE03DC9326B5E8A156C016327DEB976623328A` | `17E90F2C95BACFD023EFE3576826F20C0724341677770AB3E95626273BE89E83` | `A504259F175EE6D70822AE0D8CCA8A4525EF160CB19E4A5944B82EEA3C898109` |
| 2.1.0 RC | Não disponível | `D576440692E19816A3FA76805B377C599B8DEFC49E6F4A047547D121C9700D9E` | Incluído no pacote legado |
