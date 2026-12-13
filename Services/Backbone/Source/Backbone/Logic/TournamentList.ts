import {refreshTournament} from "./Internal/Lifecycle";
import {resolveSession} from "../../Modules/Sessions";
import { BackboneUser } from "../../Models/BackboneUser";
import { LPUser } from "../../Models/LPUser";
import { ITournament, Tournament } from "../../Models/Tournament";
import { Match } from "../../Models/Matches";
import { TournamentStatus, TournamentMatchStatus } from "../Config";
import { GetNextPhaseStarted, GetProperties } from "../Settings/Properties";
import { GetRulesSettings } from "../Settings/Rules";
import { GenerateBracketMatches } from "./GetMatches";
import { CheckPhases } from "./Internal/Phase";

export async function GetTournamentList(MaxResults: number, Page: number, AccessToken: string) {
  const LoginProviderUser = await resolveSession(AccessToken);
  const DatabaseUser = LoginProviderUser ? await BackboneUser.findOne({ UserId: LoginProviderUser.UserId }) : null;

  const TotalCount = await Tournament.countDocuments();
  const FoundTournaments = await Tournament.find()
    .sort({ StartTime: -1, TournamentId: 1 })
    .limit(MaxResults)
    .skip((Page - 1) * MaxResults);

  const Now = new Date();
  const Tournaments = [];

  for (let Tour of FoundTournaments) {
    const fresh=await refreshTournament(Tour.TournamentId);if(!fresh)continue;Tour=fresh as typeof Tour;
    const Status=Tour.Status; const Starts=new Date(Tour.StartTime), Opens=new Date(Tour.SignupStart), Closes=new Date(+Starts-75000);
    const InvitationSetting: any = {
      requirements: [
        {
          "custom-requirement": [
            {
              "@name": "server_region",
              "@value": (Tour.Region || "eu").toLowerCase(),
            },
          ],
        },
      ],
    };

    if (Tour.EntryFee && Tour.EntryFee > 0) {
      InvitationSetting["entry-fee"] = [
        {
          item: [
            {
              "@amount": Tour.EntryFee.toString(),
              "@type": "10",
              "@id": Tour.PrizepoolId?.toString() || "null",
              "@external-id": "4",
            },
          ],
        },
      ];
    }

    const PrizeSetting = (Array.isArray(Tour.Prizes) && Tour.Prizes.length > 0
      ? Tour.Prizes
      : [{ position: 1, amount: 1 }]).map((Prize) => ({
        reward: [{
          "@position": Prize.position.toString(),
          item: [{
            "@amount": Prize.amount.toString(),
            "@type": "10",
            "@id": Tour.PrizepoolId?.toString() || "null",
            "@external-id": "10",
          }],
        }],
      }));

    const WinnerData = [];
    if (Array.isArray(Tour.Winners) && Tour.Winners.length > 0) {
      WinnerData.push({
        user: Tour.Winners.map((Winner) => ({
          "@nick": Winner.nick,
          "@user-id": Winner.userId,
        })),
      });
    }

    const TournamentData = {
      id: Tour.TournamentId,
      type: Tour.TournamentType,
      status: Status,
      tournamenttime: Starts.toISOString(),
      cashStatus: 0,
      cashTournament: false,
      season: 1,
      seasonpart: 1,
      invitationopens: Opens.toISOString(),
      invitationcloses: Closes.toISOString(),
      maxinvites: Tour.MaxInvites,
      partysize: Tour.PartySize,
      currentinvites: Tour.CurrentInvites,
      phasecount: Tour.Phases.length,
      roundcount: Tour.RoundCount,
      sponsorimage: "",
      sponsorname: "",
      currentphaseid: Tour.CurrentPhaseId || 0,
      currentphasestarted: Tour.CurrentPhaseStarted?.toISOString() || null,
      nextphase: Tour.NextPhaseStarted?.toISOString() || null,
      name: Tour.TournamentName,
      image: null,
      icon: Tour.TournamentImage,
      "theme-color": Tour.TournamentColor,
      data: {
        "tournament-data": {
          "invitation-setting": [InvitationSetting],
          "rules-setting": [GetRulesSettings(Tour as unknown as ITournament)],
          "prize-setting": PrizeSetting,
          "property-setting": GetProperties(Tour as unknown as ITournament),
          "description-data": [
            {
              language: [
                {
                  "@code": "en",
                  name: [{ "#text": [{ value: Tour.TournamentName || "" }] }],
                  policy: [{ "@url": "" }],
                  general: [
                    {
                      "@main-icon": Tour.TournamentImage,
                      "@theme-color": Tour.TournamentColor,
                    },
                  ],
                },
              ],
            },
          ],
          "sponsor-data": [{ "@name": "", "@image": "" }],
          "stream-data": [{ "@stream-link": Tour.Properties.StreamURL ?? "" }],
          ...(WinnerData.length > 0 && { "winner-data": WinnerData }),
        },
      },
      privateCode: null,
      inviteId: null as string | null,
      inviteAceptedAt: null as string | null,
      inviteDeclinedAt: null,
      inviteStatus: 0,
      invitePartyId: null as string | null,
      inviteIsPartyLeader: false,
      invitePartyCode: null as string | null,
      checkIn: false,
      prizeDelivered: null as boolean | null,
      userPlace: 0,
      isAdministrator: false,
      openregistration: undefined as number | undefined,
      highlightsurl: null,
      streamurl: "",
    };

    const IsAdmin = DatabaseUser && Tour.Properties.AdminIds.includes(DatabaseUser.UserId);
    const IsInviteOnly = Tour.Properties?.IsInvitationOnly;
    const IsInvited = DatabaseUser && IsInviteOnly && Tour.Properties?.InvitedIds?.includes(DatabaseUser.UserId);

    if (IsAdmin) {
      TournamentData.isAdministrator = true;
    }
    if ((IsInviteOnly && IsInvited) || !IsInviteOnly) {
      TournamentData.openregistration = 0;
    }

    if (DatabaseUser && DatabaseUser.Tournaments.get(Tour.TournamentId.toString())) {
      const Info = DatabaseUser.Tournaments.get(Tour.TournamentId.toString());

      if (Info?.SignedUp) {
        if (IsInviteOnly && !IsInvited) {
          Info.SignedUp = false;
          await Promise.all([
            DatabaseUser.save(),
            Tournament.updateOne({ TournamentId: Tour.TournamentId }, { $inc: { CurrentInvites: -1 } }),
          ]);
        } else {
          TournamentData.inviteId = Info.InviteId?.toString() || null;
          TournamentData.invitePartyId = Info.InviteId?.toString() || null;
          TournamentData.inviteStatus = 1;
          TournamentData.inviteAceptedAt = Info.AcceptedAt?.toISOString() || null;
          TournamentData.checkIn = !!(await Match.exists({
            tournamentid: Tour.TournamentId.toString(),
            phaseid: Tour.CurrentPhaseId || 1,
            users: { $elemMatch: { "@user-id": DatabaseUser.UserId, "@checked-in": "1" } },
            status: { $in: [TournamentMatchStatus.GameReady,TournamentMatchStatus.GameInProgress] }
          }));

          if (Tour.PartySize > 1) {
            TournamentData.invitePartyCode = Info.PartyCode || null;
          }

          if (Info.PartyMembers) {
            const CurrentUserInParty = Info.PartyMembers.find((member) => member.UserId === DatabaseUser.UserId);
            if (CurrentUserInParty) {
              TournamentData.inviteIsPartyLeader = CurrentUserInParty.IsPartyLeader;
            }
          }

          if (Info.FinalPlace > 0 && Tour.Winners) {
            TournamentData.userPlace = Info.FinalPlace;
            TournamentData.prizeDelivered = Info.PrizeDelivered === true;
          }
        }
      }
    }


    Tournaments.push(TournamentData);
  }

  return {
    pagination: {
      currentPage: Page,
      maxResults: MaxResults,
      totalResultCount: TotalCount,
    },
    tournaments: Tournaments,
  };
}
