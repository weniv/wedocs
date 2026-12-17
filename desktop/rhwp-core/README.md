# 위노트에 포함한 rhwp 코어

rhwp 0.8.7, commit `1a76570e833917d15817415a53c09ad61ab3203f`에 `patches/rhwp-core`의 패치를 적용한 0.8.7-wenote.8입니다. MIT 라이선스는 원문 그대로 포함합니다.

일반 앱 빌드는 Rust 없이 이 package를 사용합니다. 코어를 바꿀 때는 `npm run rhwp:core:build`, 이어 `npm run rhwp:build`로 Studio에도 같은 WASM을 반영합니다. 필요한 고정 도구와 재검증 절차는 저장소 README를 따릅니다. `build.json`은 source·패치·도구·산출물 지문을 기록합니다.
