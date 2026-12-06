package app

import "github.com/cookrew/cookrew-app/native/core/source"

func sessionRole(id, name string, pending bool) source.SessionRole {
	return source.SessionRole{RoleID: id, Name: name, Kind: "coordinator", Pending: pending}
}
