# Real-process kit source

Copied byte for byte from `contracts/nova-ps-extension/kit/` in practice-support at commit `849d88719360e9f1a279b6199e01431d8d8c0648`.

Kit 0.0.86; declaration predicates through amendment 0.0.47. The 35-module static relative-import closure from `processes.mjs` and `declarations.mjs` is copied, together with the unchanged 0.0.18 and 0.0.19 declaration schemas and fabricated fixtures used by this repository's `checkSchemaArtefact` cases. Except for the separately pinned 0.0.42 and 0.0.45 artefacts below, later schema artefacts are not copied; the newer predicates do not establish support for those amendments. The upstream tests are not copied. `consumer-routes.test.mjs` applies the declaration predicates to real reply snapshots; absent and unknown hints are explicitly fabricated consumer cases. All viewing evidence remains model-only and certifies no renderer. The separately installed MCP SDK is a runtime dependency.

| File | SHA-256 |
| --- | --- |
| `amendment018.mjs` | `44647a00a083ee0ac98f95ec0a310f784a104cd1df257f64c5f30997842d31d9` |
| `amendment019.mjs` | `78ed7b2bfeccfc7faf39868e8d7cd9dcc5c2cfba2c3ee28151e7b9d26a61a9e1` |
| `amendment020.mjs` | `0d31f2020d60b3acfe3933305af3a7a76ca1c591f7c283c04d0f6ee41b26999f` |
| `amendment021.mjs` | `3720e7d2ea8bb98eadc50116145f75be0ad39c076e7183cb97065250f8e45190` |
| `amendment022.mjs` | `02ab2d621fe4086db55beb5903fd14e5d8df298f98e47056be219bd71e12673e` |
| `amendment024.mjs` | `92c37117694694392a8a47d680b0f1be4c3867cc7171b8c11f3047d032b68abc` |
| `amendment029.mjs` | `0bd57a95231edd96bb538034fa7adec70f0defa2dbb9018a46834df565475cfb` |
| `amendment036.mjs` | `a7c51d14da66b24bdb666948b85d5dc14ef588a217bf50fffc2290e039b225cc` |
| `amendment045.mjs` | `2179d63b681850673366ef9c955608f33f421e76af12c48390b743d3ab8a7dce` |
| `amendment046.mjs` | `b9d0f860c85e8006a19a60ebf40600ddeb01690039580521fe33eb50a8ea4687` |
| `amendment047.mjs` | `901d93bfd97affd6ea9a49de2b5d9f36071db8574ac4b384ca1913a3d3fee0d8` |
| `building-blocks.mjs` | `b34afa21c44c6af6b509cee4a64272c8dee162104b155ed94996f265c8e9eea8` |
| `call-log.mjs` | `d30d4a363448382faa91306271474526eeda84f1207e28b1689b68ca59628664` |
| `caller.mjs` | `0323a3ec35c746e6268a6fc6ee5a7dc9c5e91c2a5635ef3a09db9eaf66332d38` |
| `cleanup.mjs` | `76375948bcb6011f8585c952f32398284e667e71b4c3c3a98d55391a9691a44a` |
| `config.mjs` | `8306e23e32eb110dae259a61d8e1df288cd2c97e90a94c0a7ac8d3a806b62690` |
| `credential.mjs` | `0031a0d8311de1c678fbd85d4a719ba9ad64198ad3711b5ebbab9dca55e139b6` |
| `declaration-schema.mjs` | `dbf860debeba2d80f2e52f8ce8c123b4778326a707a591896c2797af069a8589` |
| `declaration-v0.0.18.schema.json` | `d06d962a9238eceff78e1d13d2d35e2f9cb3c611c051d808069b6f94c0651ee6` |
| `declaration-v0.0.19.schema.json` | `826817ccb748d7338b396634081d888c29138fa63a1a63a20a7be8c9264193e8` |
| `declarations.mjs` | `a949431085ab8e7c8970c6e072aeee24ddc412764fd96fb02f5277e6b8091ab8` |
| `declared-actions.mjs` | `15de1db6ee0a0c8dffc96b19775d0a7c459940dff323e9ae55b3e73f5c3a540f` |
| `file-ops-folder.mjs` | `e1ae74ae9118e1da2c2330545e4ee79e1be39e89760cabd40bcc474f2299a58b` |
| `init-elements.mjs` | `bd67ec9cc4f7223a3b828b078d4ae241057c26d6808fb9f93fe60408a4a578ec` |
| `kit.mjs` | `be3fa664b5b84c89628481f628e652b23a368dee8380b71fc5b932909d3992a5` |
| `lib/outcome.mjs` | `c27cc03e212692a1c72453c7367d6c546852205892fa010e1e187115ceba3a50` |
| `lib/owned-stdio.mjs` | `92febf49a3a0cc8aa4b21d5a099b00d7f288d027edfe2b9fbab80b38d2a874fd` |
| `lib/sdk.mjs` | `49cb9c8326864b6d35bb5fb285fff6a463dcaff681ad2e049caf1b83608d130c` |
| `person-texts.mjs` | `0a52676fb9a37f5edd9a02f5271636f29645a60bd2f80f8bd87bf28f4eafc59f` |
| `presentation.mjs` | `a96b2c3780c481de7ef02007af44968d425ebf00384261ce7af0fa256574e468` |
| `processes.mjs` | `6bb34a9f124e8fbeaaaa9bbe1e1bd3417ea4dd3634e0e5a6a2caa4148cac05a6` |
| `read-elements.mjs` | `b26aedcc8ff5fb08347af7cb49303e5ce4f109be288efc8753918bb1fe85a9f5` |
| `session.mjs` | `bf870f13790112d39f14ff87afa1b9f6bf0803fce47be88bf7fda03fe2a5f855` |
| `test/fixtures/declaration-v0.0.18/cases.json` | `48f85f987b74407b456c2c13e68fe1205fb5a9fe79e2cd910bbd989b6db3e034` |
| `test/fixtures/declaration-v0.0.19/cases.json` | `be20a3dcae26160765f5c07a0070cabf9b383393c565db047eb45e052770b46b` |
| `v006.mjs` | `8006a334400b2bd7e11a11aad04e39c3f939421fd6ec94165edab27361df63ff` |
| `v007.mjs` | `141002ceba9c8ae811167302e1135e04cde186efc31d3bce1805d17c0c97a192` |
| `v008.mjs` | `78334c250fc2876796c5ba3ab70a9ae4f29b15b3cbc0727c926c2a4e4d74c8f3` |
| `v011.mjs` | `ff8a7023d67c08fbb900db083e41ab5fe36b1ca2614fb49eeb8e1b79f2c2b3f1` |

## Amendment 0.0.42 artefacts

The schema and fabricated fixtures below are copied byte for byte from the same upstream kit directory at commit `a1febbb9b647cd5eb02c76f5c09866902e84eb3b`. The earlier artefacts and executable kit modules remain unchanged.

| File | SHA-256 |
| --- | --- |
| `declaration-v0.0.42.schema.json` | `32cc9bd4f19beace4f61a36a5695feb9c5f68898b643a099137eaab8c6d07202` |
| `test/fixtures/declaration-v0.0.42/cases.json` | `faaa1d782d2e00d7c673bcd584d6a24d44eea4bf5089144d8886019e8ea492f4` |

## Amendment 0.0.45 artefacts

The schema and fabricated fixtures below are copied byte for byte from the upstream kit at commit `50a2ba77a071efcc93564f8bbbbf79535ebd1114`. Existing executable kit modules and earlier artefacts remain unchanged. The schema covers structure; real reply tests separately exercise binding and retired property controls. These checks certify no client renderer.

| File | SHA-256 |
| --- | --- |
| `declaration-v0.0.45.schema.json` | `c61d0921af8095d319fa1d6dedde2e078f8feaf29452b3562e74a54da91a1d33` |
| `test/fixtures/declaration-v0.0.45/cases.json` | `8b97404cdb9fe4f5d6b2e44153315f23fda214ff226d0f41b069acea768e83f2` |
