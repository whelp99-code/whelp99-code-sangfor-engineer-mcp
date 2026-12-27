# 일일 점검 운영 안내

장비를 하루 한 번 **읽기만** 해서 보고서 한 장(`report.html`)과 비교용 기록(`record.json`)을 만든다.
지금 지원하는 장비는 Sangfor HCI 콘솔이며, 6.11.1_R1에서 확인했다. 콘솔 내부 API를 쓰므로 버전이
바뀌면 형식 오류로 "미점검"이 될 수 있다.

## 읽는 것과 읽지 못하는 것

| 읽음 | 읽지 못함 (보고서에 항상 표시) |
|---|---|
| 미처리 알림과 최근 48시간의 실제 대상 노드 | 노드별 하드웨어 상태 |
| 라이선스 만료일 | 볼륨 복제·복구 상태 |
| 노드 수, 오프라인 수, 메모리·디스크 합계 | VM별 상태, 백업 성공 여부 |

보내는 요청은 로그인, 로그아웃, 정해진 조회 주소뿐이다. 알림을 처리하거나 설정을 바꾸는 기능은 없다.

## 준비

1. HCI에 **Audit Admin** 계정을 만든다. 가장 좁은 계정 유형이지만 알림 처리와 로그 정리 권한이 포함되므로
   다른 용도로 쓰지 않는다.
2. 장비 인증서를 저장하고, 지문을 장비 콘솔에서 본 값과 비교한다.
   ```bash
   openssl s_client -connect <장비>:443 </dev/null | openssl x509 > device.pem
   openssl x509 -in device.pem -noout -fingerprint -sha256
   ```
3. 계정은 권한 0600인 환경 파일에 둔다. 설정 파일에는 변수 이름만 적는다.
   ```bash
   HCI_LAB_USER=healthcheck
   HCI_LAB_PASSWORD='...'
   SANGFOR_DEVICE_CA_FILE=/경로/device.pem
   ```
4. 설정 파일을 만든다.
   ```json
   {
     "site": "lab",
     "devices": [{
       "id": "hci-1", "name": "실험실 HCI", "product": "HCI", "baseUrl": "https://192.0.2.4",
       "credentialEnv": { "username": "HCI_LAB_USER", "password": "HCI_LAB_PASSWORD" }
     }]
   }
   ```

## 실행

```bash
set -a; . ./site.env; set +a
pnpm run daily:check --config site.json --out ~/.local/state/sangfor-daily-check
```

| 종료 코드 | 뜻 |
|---:|---|
| 0 | 모든 장비를 끝까지 읽었다. 이상이 없다는 뜻은 아니다 |
| 2 | 일부 장비나 항목을 읽지 못했다. 보고서에 이유가 있다 |
| 1 | 설정이나 저장 문제로 실행하지 못했다 |

로그인은 장비마다 한 번만 시도한다. 비밀번호가 틀리면 계정이 잠기지 않도록 다시 시도하지 않는다.

## 매일 실행

`docs/examples/daily-check/`의 systemd 사용자 유닛을 복사해 경로를 고친다. 저장소를 받거나 병합하는 것만으로는
켜지지 않는다.

```bash
cp docs/examples/daily-check/sangfor-daily-check.* ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now sangfor-daily-check.timer
```

## 보고서 읽기

- **점검한 범위에서 이상 없음:** 읽은 항목에 문제가 없다. 읽지 못한 항목은 따로 적힌다.
- **판단 보류 / 미점검:** 정상이라는 뜻이 아니다. 이유를 해결하고 다시 실행한다.
- **목록에서 사라짐:** 복구됐거나 누군가 콘솔에서 처리한 알림이다. 알림 목록을 끝까지 읽은 날에만 표시한다.
- 라이선스의 만료일과 장비가 표시하는 남은 일수가 다르면 둘 다 보여준다.

기록에는 장비 IP와 노드 이름이 들어 있으므로 고객 자료로 취급한다. 디스크나 서비스 일련번호처럼
장비가 식별자로 알려준 값은 `[식별자]`로 바꾼다. 문장에만 나오는 코드는 10자 이상이고 숫자가 3개 이상일 때만 가려낸다.

알림은 한 번에 1,000건까지 읽는다. 최근 48시간 기록이 이보다 많으면 발생 대상을 "일부 미점검"으로 적는다.
