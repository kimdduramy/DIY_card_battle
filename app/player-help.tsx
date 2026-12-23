"use client";

const HELP_SECTIONS = [
  { id: "goal", title: "게임 목표", body: <><p>각자 생명력 40과 카드 4장으로 시작합니다. 챔피언 자리를 빼앗고 지키면서 다른 플레이어의 생명력을 0으로 만드세요. 마지막 생존자가 승리합니다.</p></> },
  { id: "cards", title: "카드 종류", body: <><ul><li><b>캐릭터:</b> 공격력과 체력이 있으며 챔피언이나 도전자로 냅니다.</li><li><b>효과:</b> 필드의 두 자리에 놓이며 표시된 턴 동안 적용됩니다.</li><li><b>조커:</b> 다른 사람의 턴에도 조커 사용 기회가 열리면 쓸 수 있는 일회용 카드입니다.</li></ul></> },
  { id: "deck", title: "덱 준비", body: <><p>3성 캐릭터, 4성 캐릭터, 3성 효과, 공용 조커, 개인 6성, 개인 5성, 개인 조커를 한 장씩 골라 7자리를 채웁니다.</p><p>개인 5성과 6성은 서로 다른 종류여야 합니다. 6성이 캐릭터라면 5성은 효과 카드여야 합니다.</p></> },
  { id: "turn", title: "내 턴", body: <><p>먼저 카드 한 장을 뽑으며 선택 시간은 30초입니다.</p><ul><li><b>내가 챔피언:</b> 캐릭터 교체 1회와 효과 카드 1장을 선택해서 사용하고 전투 없이 끝냅니다.</li><li><b>내가 챔피언이 아님:</b> 캐릭터를 도전자로 내고, 원하면 효과 카드 1장을 낸 뒤 전투합니다.</li></ul><p>도전할 캐릭터가 없으면 두 장을 더 뽑습니다. 그래도 없으면 현재 챔피언의 공격력만큼 생명력을 잃습니다.</p></> },
  { id: "battle", title: "전투", body: <><p>챔피언과 도전자는 동시에 공격하고, 한쪽 이상이 쓰러질 때까지 같은 공격을 반복합니다.</p><p>한쪽만 살아남으면 이번 전투에서 잃은 체력의 절반을 회복합니다. 패배한 카드의 소유자는 승자 공격력만큼 생명력을 잃습니다. 도전자가 이기면 새 챔피언이 됩니다.</p><p>둘이 동시에 쓰러지면 회복은 없습니다. 도전자 소유자는 챔피언 공격력만큼, 챔피언 소유자는 도전자 공격력의 절반만큼 생명력을 잃습니다.</p><p>한 플레이어가 한 턴에 잃는 생명력은 최대 12입니다. 능력으로 캐릭터가 받는 피해는 한 턴에 6, 회복은 8, 카드 뽑기는 3장까지이며, 필드 버프는 공격력·체력마다 최대 3번, 합계 +4까지만 겹칩니다.</p></> },
  { id: "no-attack", title: "둘 다 공격할 수 없을 때", body: <><p>전투만 취소됩니다. 챔피언은 자리를 지키고 도전자 카드는 손으로 돌아갑니다. 승패·회복·연승 횟수는 바뀌지 않습니다.</p><p>효과 카드의 남은 턴 감소와 턴 종료 능력처럼 턴이 지나가며 생기는 변화는 그대로 처리됩니다.</p></> },
  { id: "effect-joker", title: "효과 카드와 조커", body: <><p>효과 카드는 빈 효과 자리에만 낼 수 있습니다. 모든 플레이어의 턴이 끝날 때 남은 턴이 1 줄고, 0이 되면 버려집니다.</p><p>조커 기회는 4초 동안 열립니다. 가장 먼저 누른 한 명이 20초 안에 조커를 고릅니다. 공개된 조커를 생존자 절반 이상이 확인하면 다시 조커 기회가 열리며, 아무도 사용하지 않을 때 다음 단계로 넘어갑니다.</p></> },
  { id: "hand", title: "손에 든 카드", body: <><p>손에는 최대 8장까지 둘 수 있습니다. 넘친 카드는 턴 종료 때 자동으로 버립니다.</p><p>6성 카드는 손에 한 장만 둘 수 있습니다. 이미 6성이 있는데 또 뽑으면 새 6성을 뽑기 카드 맨 아래로 돌리고 다른 카드를 뽑습니다.</p></> },
  { id: "champion", title: "교체·자진하차·연승", body: <><p>챔피언은 자기 턴에 손의 다른 캐릭터로 교체할 수 있습니다. 전투 직후에는 챔피언 자리를 포기하고 자진하차할 수도 있습니다. 돌아오는 캐릭터는 회복하지 않고 현재 체력을 유지합니다.</p><p>챔피언의 세 번째 연승부터 전투를 지켜본 다른 생존자들이 생명력 2를 잃습니다. 방금 싸운 도전자는 이 추가 피해를 받지 않습니다. 교체·자진하차·챔피언 변경 시 기존 연승은 초기화됩니다.</p></> },
  { id: "win", title: "게임 종료", body: <><p>생명력이 0이 되면 탈락하고 마지막 생존자가 승리합니다.</p><p>뽑기 카드가 처음 모두 떨어지면 버린 카드만 한 번 다시 섞습니다. 두 번째로 모두 떨어지면 생존자 중 생명력이 가장 높은 사람이 승리하며, 같으면 공동 승리입니다.</p></> },
];

export default function PlayerHelp({ onClose }: { onClose: () => void }) {
  return <div className="help-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="help-panel" role="dialog" aria-modal="true" aria-labelledby="help-title">
      <header><div><span>PLAYER GUIDE</span><h2 id="help-title">게임 도움말</h2></div><button type="button" onClick={onClose}>닫기 ×</button></header>
      <div className="help-layout">
        <nav aria-label="도움말 목차"><strong>목차</strong>{HELP_SECTIONS.map((section, index) => <a key={section.id} href={`#help-${section.id}`}>{index + 1}. {section.title}</a>)}</nav>
        <article className="help-content"><section className="help-quick"><strong>처음이라면 이것만 기억하세요</strong><p>카드 한 장 뽑기 → 챔피언이 아니면 캐릭터로 도전 → 조커 기회 → 한쪽이 쓰러질 때까지 전투</p></section>{HELP_SECTIONS.map((section, index) => <section id={`help-${section.id}`} key={section.id}><span>{String(index + 1).padStart(2, "0")}</span><h3>{section.title}</h3>{section.body}</section>)}</article>
      </div>
    </section>
  </div>;
}
