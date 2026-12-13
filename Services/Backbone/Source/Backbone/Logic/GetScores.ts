import { BackboneUser } from "../../Models/BackboneUser";
import { Match } from "../../Models/Matches";
import { Tournament } from "../../Models/Tournament";
import { TournamentMatchStatus, TournamentStatus, TournamentPhaseType } from "../Config";

interface ScoreUser {
  "@user-id": string;
  "@status": string;
  "@checked-in": string;
  "@is-party-leader": string;
  "@nick": string;
}

interface Score {
  partyid: string;
  phaseid: number;
  groupid: number;
  checkin: boolean;
  position: number;
  totalpoints: number;
  matchwins: number;
  matchloses: number;
  gamewins: number;
  gameloses: number;
  stat1sum: number;
  stat2sum: number;
  loseweight: number;
  totalrounds: number;
  seed: number;
  users: ScoreUser[];
}

export async function GetScores(
  TournamentId: string,
  PhaseId: number,
  GroupId: number,
  MaxResults: number,
  Page: number
) {
  try {
    const Skip = (Page - 1) * MaxResults;
    const ActualPhaseId = PhaseId || 1;
    const TournamentIdStr = TournamentId.toString();

    const TournamentDoc = await Tournament.findOne({ TournamentId: TournamentIdStr }).lean();
    if (!TournamentDoc) {
      throw new Error(`invalid tournamentid: ${TournamentIdStr}`);
    }

    const IsFinalPhase = ActualPhaseId === TournamentDoc.Phases.length;
    const IsTournamentEnded = TournamentDoc.Status === TournamentStatus.Finished;

    const PhaseConfig = TournamentDoc.Phases[ActualPhaseId - 1];
    const PhaseTypeNum = Number(PhaseConfig?.PhaseType) || TournamentPhaseType.SingleEliminationBracket;
    const PhaseType = TournamentPhaseType[PhaseTypeNum] as keyof typeof TournamentPhaseType;
    const IsPointBasedPhase = PhaseType === "RoundRobin" || PhaseType === "Arena";

    const AllMatches = await Match.find({
      tournamentid: TournamentIdStr,
      phaseid: ActualPhaseId,
      groupid: GroupId,
    }).sort({roundid:1,matchid:1,id:1}).lean();

    const AllBackboneUsers = await BackboneUser.find({
      [`Tournaments.${TournamentIdStr}`]: { $exists: true },
    })
      .select("UserId Username Tournaments TournamentsWon")
      .lean();

    const UserMap = new Map<string, any>();
    for (const BBUser of AllBackboneUsers) {
      try {
        const TournamentData = (BBUser.Tournaments as any).get
          ? (BBUser.Tournaments as any).get(TournamentIdStr)
          : (BBUser.Tournaments as any)[TournamentIdStr];

        if (TournamentData) {
          UserMap.set(BBUser.UserId, {
            user: BBUser,
            tournamentData: TournamentData,
          });
        }
      } catch (err) {
        console.error(`error while getting ${BBUser.Username} data:`, err);
        continue;
      }
    }

    const TeamScoreMap = new Map<string, any>();

    let LastRoundNumber = 0;
    for (const MatchDoc of AllMatches) {
      if (MatchDoc.roundid > LastRoundNumber) {
        LastRoundNumber = MatchDoc.roundid;
      }
    }

    const LastRoundMatches = AllMatches.filter((m) => m.roundid === LastRoundNumber);
    const AllLastRoundClosed = LastRoundMatches.every(
      (m) => m.status === TournamentMatchStatus.Closed || m.status === TournamentMatchStatus.GameFinished
    );

    for (const MatchDoc of AllMatches) {
      if (!MatchDoc.users || MatchDoc.users.length === 0) continue;

      const TeamMap = new Map<string, any[]>();
      for (const User of MatchDoc.users) {
        const TeamId = User["@team-id"];
        if (!TeamId) continue;

        if (!TeamMap.has(TeamId)) {
          TeamMap.set(TeamId, []);
        }
        TeamMap.get(TeamId)!.push(User);
      }

      for (const [TeamId, TeamUsers] of TeamMap.entries()) {
        if (TeamUsers.length === 0) continue;

        let PartyLeaderUserId = TeamUsers[0]["@user-id"];
        let PartyMembers: any[] = [];
        const PartyLeaderData = UserMap.get(PartyLeaderUserId);
        for (const TeamUser of TeamUsers) {
          const UserId = TeamUser["@user-id"];
          const UserData = UserMap.get(UserId);

          if (UserData && UserData.tournamentData.PartyMembers && UserData.tournamentData.PartyMembers.length > 0) {
            PartyMembers = UserData.tournamentData.PartyMembers;
            const Leader = PartyMembers.find((pm: any) => pm.IsPartyLeader === true);
            if (Leader) {
              PartyLeaderUserId = Leader.UserId;
            }
            break;
          }
        }

        const PartyId = UserMap.get(PartyLeaderUserId)?.tournamentData?.InviteId?.toString() || PartyLeaderUserId;

        if (!TeamScoreMap.has(PartyId)) {
          const SortedUsers = [...TeamUsers].sort((a, b) => {
            const aUserId = a["@user-id"];
            const bUserId = b["@user-id"];
            const aIsLeader = aUserId === PartyLeaderUserId;
            const bIsLeader = bUserId === PartyLeaderUserId;

            if (aIsLeader !== bIsLeader) {
              return aIsLeader ? -1 : 1;
            }
            return aUserId.localeCompare(bUserId);
          });

          TeamScoreMap.set(PartyId, {
            partyid: PartyId,
            phaseid: ActualPhaseId,
            groupid: GroupId,
            checkin: false,
            position: 0,
            totalpoints: 0,
            matchwins: 0,
            matchloses: 0,
            gamewins: 0,
            gameloses: 0,
            stat1sum: 0,
            stat2sum: 0,
            loseweight: 0,
            totalrounds: 0,
            seed: 0,
            users: SortedUsers.map((u) => ({
              "@user-id": u["@user-id"],
              "@status": "1",
              "@checked-in": u["@checked-in"],
              "@is-party-leader": u["@user-id"] === PartyLeaderUserId ? "1" : "0",
              "@nick": u["@nick"],
            })),
          });
        }

        const ScoreEntry = TeamScoreMap.get(PartyId);

        const IsCheckedIn = TeamUsers.some((u) => u["@checked-in"] === "1");
        if (IsCheckedIn) {
          ScoreEntry.checkin = true;
        }

        if (
          MatchDoc.status === TournamentMatchStatus.Closed ||
          MatchDoc.status === TournamentMatchStatus.GameFinished
        ) {
          const IsWinner = TeamUsers.some((u) => u["@match-winner"] === "1");
          if (IsWinner) {
            ScoreEntry.checkin = true;
          }

          ScoreEntry.totalrounds += 1;

          let IsWinnerFinal = TeamUsers.some((u) => u["@match-winner"] === "1");

          if (!IsWinnerFinal) {
            for (const TeamUser of TeamUsers) {
              const UserId = TeamUser["@user-id"];
              const UserData = UserMap.get(UserId);

              if (UserData && UserData.tournamentData.UserMatches) {
                const UserMatch = UserData.tournamentData.UserMatches.find((um: any) => um.id === MatchDoc.id);
                if (UserMatch && UserMatch.users) {
                  const MatchUser = UserMatch.users.find((u: any) => u["@user-id"] === UserId);
                  if (MatchUser && MatchUser["@match-winner"] === "1") {
                    IsWinnerFinal = true;
                    break;
                  }
                }
              }
            }
          }

          const TeamScore = parseInt(TeamUsers[0]["@team-score"] || "0");
          const UserScore = parseInt(TeamUsers[0]["@user-score"] || "0");
          const ActualScore = Math.max(TeamScore, UserScore);
          const MatchPoints = parseInt(TeamUsers[0]["@match-points"] || "0");

          if (IsWinnerFinal) {
            ScoreEntry.matchwins += 1;
            ScoreEntry.totalpoints += MatchPoints > 0 ? MatchPoints : 1;
            ScoreEntry.gamewins += ActualScore > 0 ? ActualScore : 1;
          } else {
            ScoreEntry.matchloses += 1;

            let OpponentScore = 0;
            for (const [OtherTeamId, OtherTeamUsers] of TeamMap.entries()) {
              if (OtherTeamId !== TeamId) {
                const OtherIsWinner = OtherTeamUsers.some((u) => u["@match-winner"] === "1");
                if (OtherIsWinner) {
                  const OtherTeamScore = parseInt(OtherTeamUsers[0]["@team-score"] || "0");
                  const OtherUserScore = parseInt(OtherTeamUsers[0]["@user-score"] || "0");
                  OpponentScore = Math.max(OtherTeamScore, OtherUserScore);
                  break;
                }
              }
            }

            ScoreEntry.gameloses += OpponentScore > 0 ? OpponentScore : 1;
            ScoreEntry.loseweight += ScoreEntry.totalrounds;
          }
        }
      }
    }

    const Scores: Score[] = Array.from(TeamScoreMap.values());

    Scores.sort((a, b) => {
      if (b.totalpoints !== a.totalpoints) return b.totalpoints - a.totalpoints;
      if (b.matchwins !== a.matchwins) return b.matchwins - a.matchwins;
      if (a.matchloses !== b.matchloses) return a.matchloses - b.matchloses;
      if (b.gamewins !== a.gamewins) return b.gamewins - a.gamewins;
      if (a.gameloses !== b.gameloses) return a.gameloses - b.gameloses;
      if (a.loseweight !== b.loseweight) return a.loseweight - b.loseweight;
      return (a.users.find(u=>u["@is-party-leader"]==="1")?.["@user-id"]||a.partyid).localeCompare(b.users.find(u=>u["@is-party-leader"]==="1")?.["@user-id"]||b.partyid,"en");
    });

    for (let i = 0; i < Scores.length; i++) {
      Scores[i].position = i + 1;
    }

    const TotalCount = Scores.length;
    const PaginatedScores = Scores.slice(Skip, Skip + MaxResults);

    return {
      pagination: {
        totalResultCount: TotalCount,
        maxResults: MaxResults,
        currentPage: Page,
      },
      scores: PaginatedScores,
    };
  } catch (err) {
    console.error("Hey, there was an error while fetching GetScores:", err);
    throw err;
  }
}
