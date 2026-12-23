import type { MyfinBackendServices } from "./http-api.js";
import type { IdentityApplicationService } from "./identity-service.js";
import type { OrganizationApplicationService } from "./organization-service.js";
import type { SubscriptionApplicationService } from "./subscription-service.js";

/** Composes identity, organization and billing domains behind one authenticated HTTP boundary. */
export function composeMyfinBackendServices(
  identity: IdentityApplicationService,
  organizations: OrganizationApplicationService,
  subscriptions: SubscriptionApplicationService
): MyfinBackendServices {
  return {
    register: input => identity.register(input),
    verifyEmail: (input,deviceId) => identity.verifyEmail(input,deviceId),
    login: input => identity.login(input),
    refresh: token => identity.refresh(token),
    logout: principal => identity.logout(principal),
    startRecovery: input => identity.startRecovery(input),
    completeRecovery: input => identity.completeRecovery(input),
    authenticate: token => identity.authenticate(token),
    getProfile: principal => identity.getProfile(principal),
    updateProfile: (principal,input) => identity.updateProfile(principal,input),
    listOrganizations: principal => organizations.listOrganizations(principal),
    getOrganization: (principal,id) => organizations.getOrganization(principal,id),
    updateOrganization: (principal,id,input) => organizations.updateOrganization(principal,id,input),
    listMembers: (principal,id) => organizations.listMembers(principal,id),
    inviteMember: (principal,id,email,role) => organizations.inviteMember(principal,id,email,role),
    listPlans: () => subscriptions.listPlans(),
    getSubscription: principal => subscriptions.getSubscription(principal),
    createSubscriptionCheckout: (principal,mode) => subscriptions.createCheckout(principal,mode),
    cancelSubscription: principal => subscriptions.cancelSubscription(principal)
  };
}
